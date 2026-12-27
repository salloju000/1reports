using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Xunit;

/// <summary>Reports made on a schedule: when, with which dates, for whom, and what happens when one can't be made.</summary>
public sealed class ScheduleTests
{
    private const string Schedules = "/api/schedules";
    private static readonly TimeZoneInfo India = TimeZoneInfo.FindSystemTimeZoneById("Asia/Kolkata");

    [Fact]
    public async Task AScheduledReportIsReadyAtOnceAndThenEveryDay()
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        await AddAsync(asha);
        await hub.CheckAsync();

        var schedule = Assert.Single(await ListAsync(asha));
        Assert.Equal("Daily production", schedule.GetProperty("reportName").GetString());
        Assert.Equal("07:00", schedule.GetProperty("time").GetString());
        Assert.Equal("@yesterday", schedule.GetProperty("values").GetProperty("From Date").GetString());
        var first = Assert.Single(schedule.GetProperty("runs").EnumerateArray());
        Assert.Equal("ready", first.GetProperty("status").GetString());
        var yesterday = Today(hub).AddDays(-1).ToString("yyyy-MM-dd");
        Assert.Equal(yesterday, first.GetProperty("values").GetProperty("From Date").GetString());
        Assert.Equal(1, await NewAsync(asha));

        using var file = await asha.GetAsync($"{Schedules}/runs/{first.GetProperty("id").GetString()}/file");
        Assert.Equal("application/pdf", file.Content.Headers.ContentType?.MediaType);
        Assert.Equal($"%PDF-{yesterday}", await file.Content.ReadAsStringAsync());
        Assert.Equal(0, await NewAsync(asha));

        // Nothing more until its time comes, then exactly one, on yesterday as it is then.
        await hub.CheckAsync();
        Assert.Equal(1, hub.Reports.Runs);
        var next = schedule.GetProperty("nextRunAt").GetDateTimeOffset();
        Assert.Equal(new TimeSpan(7, 0, 0), TimeZoneInfo.ConvertTime(next, India).TimeOfDay);
        hub.Time.Advance(next - hub.Time.GetUtcNow());
        await hub.CheckAsync();
        await hub.CheckAsync();
        Assert.Equal(2, hub.Reports.Runs);
        using var again = await hub.SignInAsync("asha");
        var newest = Assert.Single(await ListAsync(again)).GetProperty("runs")[0];
        Assert.Equal(Today(hub).AddDays(-1).ToString("yyyy-MM-dd"), newest.GetProperty("values").GetProperty("To Date").GetString());
        Assert.Equal(1, await NewAsync(again));
    }

    [Fact]
    public async Task RunsMissedWhileTheAppWasStoppedBecomeOneForTheLatestDay()
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        await AddAsync(asha);
        await hub.CheckAsync();
        // Four of its times pass, the last of them two hours ago.
        var next = await hub.WithDbAsync(db => db.Schedules.Select(row => row.NextRunAt).SingleAsync());
        hub.Time.Advance(next.AddDays(3).AddHours(2) - hub.Time.GetUtcNow());
        await hub.CheckAsync();

        var runs = await hub.WithDbAsync(db => db.ScheduledRuns.OrderBy(row => row.DueAt).ToListAsync());
        Assert.Equal(2, runs.Count);
        Assert.Equal(next.AddDays(3), runs[1].DueAt);
        Assert.Equal(next.AddDays(4), await hub.WithDbAsync(db => db.Schedules.Select(row => row.NextRunAt).SingleAsync()));
    }

    [Fact]
    public async Task ASchedulesReportsAreNobodyElsesNotEvenAnAdministrators()
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        using var admin = await hub.SignInAsync("admin");
        var id = await AddAsync(asha);
        await hub.CheckAsync();
        var run = await hub.WithDbAsync(db => db.ScheduledRuns.Select(row => row.Id).SingleAsync());

        Assert.Empty(await ListAsync(admin));
        Assert.Equal(0, await NewAsync(admin));
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync($"{Schedules}/runs/{run}/file")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.PutAsJsonAsync($"{Schedules}/{id}", Body())).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.PostAsync($"{Schedules}/{id}/run", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.DeleteAsync($"{Schedules}/{id}")).StatusCode);

        using var stranger = hub.Hub.Browser();
        Assert.Equal(HttpStatusCode.Unauthorized, (await stranger.GetAsync(Schedules)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await stranger.GetAsync($"{Schedules}/runs/{run}/file")).StatusCode);
        asha.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        Assert.Equal(HttpStatusCode.BadRequest, (await asha.DeleteAsync($"{Schedules}/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await asha.PostAsJsonAsync(Schedules, Body())).StatusCode);
    }

    [Theory]
    [InlineData("unassigned", "no-access", HttpStatusCode.NotFound)]
    [InlineData("restricted", "account-restricted", HttpStatusCode.Forbidden)]
    [InlineData("suspended", "no-access", null)]
    [InlineData("inactive", "no-access", null)]
    public async Task LosingAccessStopsBothTheRunsAndTheReportsAlreadyMade(string change, string reason, HttpStatusCode? opening)
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        await AddAsync(asha);
        await hub.CheckAsync();
        var ready = await hub.WithDbAsync(db => db.ScheduledRuns.Select(row => row.Id).SingleAsync());
        await hub.WithDbAsync(async db =>
        {
            var profile = await db.UserProfiles.SingleAsync(row => row.UserId == "asha");
            if (change == "unassigned") db.DepartmentReports.RemoveRange(db.DepartmentReports);
            if (change == "restricted") profile.Restricted = true;
            if (change == "suspended") profile.SuspendedUntil = hub.Time.GetUtcNow().AddDays(30);
            if (change == "inactive") (await db.Users.SingleAsync(row => row.Id == "asha")).LockoutEnd = EmployeeAdministration.DisabledUntil;
            return await db.SaveChangesAsync();
        });
        if (opening is not null) Assert.Equal(opening, (await asha.GetAsync($"{Schedules}/runs/{ready}/file")).StatusCode);

        hub.Time.Advance(TimeSpan.FromDays(1));
        await hub.CheckAsync();
        var run = await hub.WithDbAsync(db => db.ScheduledRuns.OrderByDescending(row => row.DueAt).FirstAsync());
        Assert.Equal((ScheduledRunStatus.Failed, reason), (run.Status, run.Reason));
        Assert.Equal(1, hub.Reports.Runs);
    }

    [Fact]
    public async Task AFailedReportIsTriedOnceMoreAndThenSaysWhy()
    {
        await using var hub = await StartAsync();
        hub.Reports.Answer = () => Results.StatusCode(504);
        using var asha = await hub.SignInAsync("asha");
        var id = await AddAsync(asha);
        await hub.CheckAsync();
        await hub.CheckAsync();
        Assert.Equal(1, hub.Reports.Runs);
        Assert.Equal("waiting", (await RunsAsync(asha))[0].GetProperty("status").GetString());

        hub.Time.Advance(ScheduleRunner.RetryAfter);
        await hub.CheckAsync();
        Assert.Equal(2, hub.Reports.Runs);
        var failed = Assert.Single(await RunsAsync(asha));
        Assert.Equal(("failed", "timeout"), (failed.GetProperty("status").GetString(), failed.GetProperty("reason").GetString()));
        Assert.Equal(HttpStatusCode.NotFound, (await asha.GetAsync($"{Schedules}/runs/{failed.GetProperty("id").GetString()}/file")).StatusCode);

        hub.Reports.Answer = null;
        Assert.Equal(HttpStatusCode.NoContent, (await asha.PostAsync($"{Schedules}/{id}/run", null)).StatusCode);
        await hub.CheckAsync();
        Assert.Equal("ready", (await RunsAsync(asha))[0].GetProperty("status").GetString());
    }

    /// <summary>A report file that is slow to read while the app starts is left out of the list until a later scan.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AReportMissingFromTheListIsTriedOnceMore(bool comesBack)
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        await AddAsync(asha);
        var all = hub.Reports.Entries;
        hub.Reports.Entries = [.. all.Where(entry => entry.Id != "daily")];
        await hub.CheckAsync();
        var run = await hub.WithDbAsync(db => db.ScheduledRuns.AsNoTracking().SingleAsync());
        Assert.Equal((ScheduledRunStatus.Waiting, "report-missing"), (run.Status, run.Reason));

        if (comesBack) hub.Reports.Entries = all;
        hub.Time.Advance(ScheduleRunner.RetryAfter);
        await hub.CheckAsync();
        run = await hub.WithDbAsync(db => db.ScheduledRuns.AsNoTracking().SingleAsync());
        Assert.Equal(comesBack ? (ScheduledRunStatus.Ready, null) : (ScheduledRunStatus.Failed, "report-missing"), (run.Status, run.Reason));
        Assert.Equal(comesBack ? 1 : 0, hub.Reports.Runs);
    }

    [Fact]
    public async Task PeopleComeFirstWhenTheReportEngineIsBusy()
    {
        await using var hub = await StartAsync();
        hub.Reports.Answer = () => Results.StatusCode(429);
        using var asha = await hub.SignInAsync("asha");
        await AddAsync(asha);
        for (var turn = 0; turn < 5; turn++) await hub.CheckAsync();
        Assert.Equal("waiting", Assert.Single(await RunsAsync(asha)).GetProperty("status").GetString());
        hub.Reports.Answer = null;
        await hub.CheckAsync();
        Assert.Equal("ready", Assert.Single(await RunsAsync(asha)).GetProperty("status").GetString());
    }

    [Fact]
    public async Task ARunCutOffWhenTheAppStoppedIsMadeAgain()
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        await AddAsync(asha);
        await hub.CheckAsync();
        await hub.WithDbAsync(async db =>
        {
            var run = await db.ScheduledRuns.SingleAsync();
            (run.Status, run.StartedAt, run.FinishedAt) = (ScheduledRunStatus.Running, hub.Time.GetUtcNow(), null);
            db.ScheduledFiles.RemoveRange(db.ScheduledFiles);
            return await db.SaveChangesAsync();
        });
        await hub.CheckAsync();
        Assert.Equal(1, hub.Reports.Runs);
        hub.Time.Advance(TimeSpan.FromMinutes(11));
        await hub.CheckAsync();
        Assert.Equal(2, hub.Reports.Runs);
        Assert.Equal("ready", Assert.Single(await RunsAsync(asha)).GetProperty("status").GetString());
    }

    [Fact]
    public async Task ChangingTheTimeMakesNothingNewButOtherParametersDo()
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        var id = await AddAsync(asha);
        await hub.CheckAsync();

        using var later = await asha.PutAsJsonAsync($"{Schedules}/{id}", Body(time: "18:30", frequency: "weekly", day: 6));
        Assert.Equal(HttpStatusCode.OK, later.StatusCode);
        await hub.CheckAsync();
        Assert.Equal(1, hub.Reports.Runs);
        var next = TimeZoneInfo.ConvertTime(Assert.Single(await ListAsync(asha)).GetProperty("nextRunAt").GetDateTimeOffset(), India);
        Assert.Equal((DayOfWeek.Saturday, new TimeSpan(18, 30, 0)), (next.DayOfWeek, next.TimeOfDay));

        hub.Time.Advance(TimeSpan.FromMinutes(1));
        using var today = await asha.PutAsJsonAsync($"{Schedules}/{id}", Body(date: "@today"));
        Assert.Equal(HttpStatusCode.OK, today.StatusCode);
        await hub.CheckAsync();
        Assert.Equal(Today(hub).ToString("yyyy-MM-dd"), (await RunsAsync(asha))[0].GetProperty("values").GetProperty("From Date").GetString());

        Assert.Equal(HttpStatusCode.NoContent, (await asha.DeleteAsync($"{Schedules}/{id}")).StatusCode);
        Assert.Empty(await ListAsync(asha));
        Assert.Equal(0, await NewAsync(asha));
    }

    [Fact]
    public async Task OnlySchedulesThatCanRunAreSaved()
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        async Task<HttpStatusCode> TryAsync(object body) { using var response = await asha.PostAsJsonAsync(Schedules, body); return response.StatusCode; }

        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(Body(frequency: "hourly")));
        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(Body(frequency: "weekly", day: 7)));
        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(Body(frequency: "monthly", day: 0)));
        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(Body(time: "25:00")));
        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(Body(date: "@tomorrow")));
        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(new { reportId = "daily", frequency = "daily", time = "07:00" }));
        Assert.Equal(HttpStatusCode.NotFound, await TryAsync(Body(report: "secret")));
        Assert.Equal(HttpStatusCode.NotFound, await TryAsync(new { }));
        // A report without parameters needs none.
        Assert.Equal(HttpStatusCode.OK, await TryAsync(new { reportId = "label", frequency = "daily", time = "07:00", timeZone = "Not/AZone" }));
        for (var more = 1; more < ScheduleEndpoints.MaxSchedules; more++) Assert.Equal(HttpStatusCode.OK, await TryAsync(Body()));
        Assert.Equal(HttpStatusCode.Conflict, await TryAsync(Body()));
    }

    [Fact]
    public async Task ReportsAreClearedAwayAfterThirtyDays()
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        await AddAsync(asha);
        await hub.CheckAsync();
        for (var day = 0; day < 33; day++)
        {
            hub.Time.Advance(TimeSpan.FromDays(1));
            await hub.CheckAsync();
        }
        var oldest = await hub.WithDbAsync(db => db.ScheduledRuns.MinAsync(row => row.DueAt));
        Assert.InRange(hub.Time.GetUtcNow() - oldest, TimeSpan.FromDays(28), ScheduleRunner.Keep);
    }

    [Theory]
    [InlineData("daily", 0, 420, "2026-12-26T06:59", "2026-12-26T07:00")]
    [InlineData("daily", 0, 420, "2026-12-26T07:00", "2026-12-27T07:00")]
    [InlineData("weekly", 1, 0, "2026-12-26T12:00", "2026-12-28T00:00")]
    [InlineData("monthly", 31, 1080, "2027-01-31T19:00", "2027-02-28T18:00")]
    [InlineData("monthly", 1, 420, "2026-12-26T12:00", "2027-01-01T07:00")]
    public void TheNextTimeFollowsThePersonsCalendar(string frequency, int day, int minutes, string after, string expected)
    {
        static DateTimeOffset At(string local) => new(DateTime.Parse(local, System.Globalization.CultureInfo.InvariantCulture), TimeSpan.FromMinutes(330));
        var schedule = new HubSchedule { UserId = "", ReportId = "", Values = "", TimeZone = "", Frequency = frequency, Day = day, Minutes = minutes };
        Assert.Equal(At(expected), ScheduleTime.Next(schedule, India, At(after)));
    }

    [Fact]
    public void TheClockChangingNeverSkipsOrStopsASchedule()
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById("Europe/London");
        // 01:30 doesn't exist on 29 March 2026 and comes twice on 25 October.
        var schedule = new HubSchedule { UserId = "", ReportId = "", Values = "", TimeZone = "", Frequency = "daily", Minutes = 90 };
        foreach (var start in new[] { new DateTimeOffset(2026, 3, 27, 12, 0, 0, TimeSpan.Zero), new DateTimeOffset(2026, 10, 23, 12, 0, 0, TimeSpan.Zero) })
        {
            var days = new List<DateOnly>();
            for (var at = start; days.Count < 5;) days.Add(ScheduleTime.Day(at = ScheduleTime.Next(schedule, zone, at), zone));
            Assert.Equal(Enumerable.Range(1, 5).Select(day => DateOnly.FromDateTime(start.Date).AddDays(day)), days);
        }
    }

    [Theory]
    [InlineData("@month-start", "@yesterday", "2026-12-26", "2026-12-01", "2026-12-25")]
    // On the 1st, the month up to yesterday is the whole month before.
    [InlineData("@month-start", "@yesterday", "2027-01-01", "2026-12-01", "2026-12-31")]
    [InlineData("@month-start", "@today", "2027-01-01", "2027-01-01", "2027-01-01")]
    [InlineData("@last-month-start", "@last-month-end", "2027-03-01", "2027-02-01", "2027-02-28")]
    [InlineData("@7-days-ago", "@month-end", "2027-01-03", "2026-12-27", "2027-01-31")]
    [InlineData("2026-04-01", "@yesterday", "2026-12-26", "2026-04-01", "2026-12-25")]
    public void DatesMoveWithTheDayTheReportIsFor(string from, string to, string day, string start, string end)
    {
        CrystalPrompt Prompt(string name, string kind, bool range = false) => new(name, name, kind, false, false, range, []);
        static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);
        var values = MovingDate.Resolve(
            [Prompt("From", "Date"), Prompt("To", "Date"), Prompt("Period", "DateTime", range: true), Prompt("Note", "String")],
            new() { ["From"] = Json(from), ["To"] = Json(to), ["Period"] = Json(new { start = $"{from}T06:00", end = $"{to}T06:00" }), ["Note"] = Json("@today") },
            DateOnly.Parse(day, System.Globalization.CultureInfo.InvariantCulture));
        Assert.Equal((start, end), (values["From"].GetString(), values["To"].GetString()));
        Assert.Equal(($"{start}T06:00", $"{end}T06:00"), (values["Period"].GetProperty("start").GetString(), values["Period"].GetProperty("end").GetString()));
        Assert.Equal("@today", values["Note"].GetString());
    }

    private static object Body(string report = "daily", string frequency = "daily", int? day = null, string time = "07:00", string date = "@yesterday") => new
    {
        reportId = report, frequency, day, time, timeZone = "Asia/Kolkata",
        values = new Dictionary<string, object> { ["Compnum"] = "50", ["From Date"] = date, ["To Date"] = date },
    };

    private static async Task<string> AddAsync(HttpClient client)
    {
        using var response = await client.PostAsJsonAsync(Schedules, Body());
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var body = await response.Content.ReadFromJsonAsync<JsonDocument>();
        return body!.RootElement.GetProperty("id").GetString()!;
    }

    private static async Task<JsonElement[]> ListAsync(HttpClient client) => (await SignedInHub.JsonAsync(client, Schedules)).EnumerateArray().ToArray();
    private static async Task<JsonElement[]> RunsAsync(HttpClient client) =>
        Assert.Single(await ListAsync(client)).GetProperty("runs").EnumerateArray().ToArray();
    private static async Task<int> NewAsync(HttpClient client) => (await SignedInHub.JsonAsync(client, $"{Schedules}/new")).GetProperty("count").GetInt32();
    private static DateOnly Today(ScheduledHub hub) => ScheduleTime.Day(hub.Time.GetUtcNow(), India);

    private static async Task<ScheduledHub> StartAsync()
    {
        var reports = new ScriptedReports();
        var hub = await SignedInHub.StartAsync(services =>
        {
            services.RemoveAll<ICrystalReportCatalog>();
            services.AddSingleton<ICrystalReportCatalog>(reports);
        });
        await hub.WithDbAsync(db =>
        {
            foreach (var report in new[] { "daily", "label" })
                db.DepartmentReports.Add(new(SignedInHub.Printing, report, DateTimeOffset.UtcNow, "admin"));
            return db.SaveChangesAsync();
        });
        return new(hub, reports);
    }

    private sealed record ScheduledHub(SignedInHub Hub, ScriptedReports Reports) : IAsyncDisposable
    {
        internal SignedInHub.Clock Time => Hub.Time;
        /// <summary>The runner's own turn. It also takes turns by itself in the background; the two never overlap.</summary>
        internal Task CheckAsync() => Hub.Factory.Services.GetRequiredService<ScheduleRunner>().CheckAsync(default);
        internal Task<HttpClient> SignInAsync(string user) => Hub.SignInAsync(user);
        internal Task<T> WithDbAsync<T>(Func<HubIdentityDb, Task<T>> read) => Hub.WithDbAsync(read);
        public ValueTask DisposeAsync() => Hub.DisposeAsync();
    }

    /// <summary>Two reports everyone in Printing can open and one nobody can. Each PDF is just the date it was asked for.</summary>
    internal sealed class ScriptedReports : ICrystalReportCatalog
    {
        private static readonly CrystalPrompt[] Prompts =
        [
            new("Compnum", "Compnum", "Number", false, false, false, []),
            new("From Date", "From Date", "Date", false, false, false, []),
            new("To Date", "To Date", "Date", false, false, false, []),
        ];
        private int runs;
        internal int Runs => runs;
        internal Func<IResult>? Answer { get; set; }
        public CrystalEntry[] Entries { get; set; } =
        [
            new("daily", "Daily production", "Production", "v1", Prompts, @"D:\Reports\Daily.rpt", @"D:\Reports", [], DateTime.UtcNow, "", "", []),
            new("label", "Label", "Labels", "v1", [], @"D:\Reports\Label.rpt", @"D:\Reports", [], DateTime.UtcNow, "", "", []),
            new("secret", "Salaries", "Accounts", "v1", Prompts, @"D:\Reports\Secret.rpt", @"D:\Reports", [], DateTime.UtcNow, "", "", []),
        ];
        public bool Ready => true;
        public IResult OperatorStatus() => throw new NotSupportedException();
        public CrystalRoot[] Roots() => [];
        public CrystalBinding[] Bind(CrystalDataSource[] sources) => [];
        public void Rescan() { }
        public Task<CrystalInspection> InspectAsync(byte[] template, CancellationToken cancellation) => throw new NotSupportedException();
        public Task<IResult?> VerifyAsync(byte[] template, CrystalBinding connection, StoredCredential credential, string subject,
            CancellationToken cancellation) => throw new NotSupportedException();
        public Task<IResult> RenderAsync(CrystalEntry entry, CrystalRequest request, string subject, CancellationToken cancellation,
            Func<RenderStep, Task>? onStep = null)
        {
            Interlocked.Increment(ref runs);
            var date = request.Values.TryGetValue("From Date", out var from) ? from.GetString() : "none";
            return Task.FromResult(Answer?.Invoke() ?? Results.File(Encoding.ASCII.GetBytes($"%PDF-{date}"), "application/pdf"));
        }
        public Task<string[]> NeedsSetupAsync(CrystalBinding[] connections, CancellationToken cancellation) => Task.FromResult(Array.Empty<string>());
    }
}
