using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Xunit;

/// <summary>Parameters saved under a name: whose they are, who sees them, and what may be saved.</summary>
public sealed class SavedSetTests
{
    private const string Sets = "/api/reports/daily/sets";

    [Fact]
    public async Task ASetIsSavedReplacedAndRemovedByItsOwner()
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");

        using var created = await asha.PostAsJsonAsync(Sets, new { name = "  Printing,   this month ", values = Values("@month-start", "@today") });
        Assert.Equal(HttpStatusCode.OK, created.StatusCode);
        var set = Assert.Single(await ListAsync(asha));
        Assert.Equal("Printing, this month", set.GetProperty("name").GetString());
        Assert.Equal("@month-start", set.GetProperty("values").GetProperty("From Date").GetString());
        Assert.True(set.GetProperty("mine").GetBoolean());
        Assert.True(set.GetProperty("canChange").GetBoolean());
        Assert.False(set.GetProperty("shared").GetBoolean());
        var id = set.GetProperty("id").GetString();

        // The same name in other letters is still the same name.
        using var again = await asha.PostAsJsonAsync(Sets, new { name = "printing, THIS month", values = Values() });
        Assert.Contains("already have", await again.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.BadRequest, again.StatusCode);

        using var replaced = await asha.PutAsJsonAsync($"{Sets}/{id}", new { name = "Printing, this month", values = Values("@yesterday", "@yesterday") });
        Assert.Equal(HttpStatusCode.OK, replaced.StatusCode);
        Assert.Equal("@yesterday", Assert.Single(await ListAsync(asha)).GetProperty("values").GetProperty("From Date").GetString());

        Assert.Equal(HttpStatusCode.NoContent, (await asha.DeleteAsync($"{Sets}/{id}")).StatusCode);
        Assert.Empty(await ListAsync(asha));
        Assert.Equal(HttpStatusCode.NotFound, (await asha.DeleteAsync($"{Sets}/{id}")).StatusCode);
        // A person's own sets are their business, not the audit log's.
        Assert.Empty(await hub.WithDbAsync(db => db.AuditEvents.Where(row => row.Kind.StartsWith("parameters")).ToListAsync()));
    }

    [Fact]
    public async Task APrivateSetIsNobodyElsesNotEvenAnAdministrators()
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        using var admin = await hub.SignInAsync("admin");
        using var _ = await asha.PostAsJsonAsync(Sets, new { name = "Mine", values = Values() });
        var id = Assert.Single(await ListAsync(asha)).GetProperty("id").GetString();

        Assert.Empty(await ListAsync(admin));
        Assert.Equal(HttpStatusCode.NotFound, (await admin.DeleteAsync($"{Sets}/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.PutAsJsonAsync($"{Sets}/{id}", new { name = "Taken", values = Values() })).StatusCode);
        // Nor can the id be used through another report.
        Assert.Equal(HttpStatusCode.NotFound, (await asha.DeleteAsync($"/api/reports/label/sets/{id}")).StatusCode);
        Assert.Single(await ListAsync(asha));
    }

    [Fact]
    public async Task AnAdministratorSharesASetWithEveryoneWhoCanOpenTheReport()
    {
        await using var hub = await StartAsync();
        await hub.AddAsync("ravi", "Ravi Kumar", HubRole.UserKey);
        await hub.WithDbAsync(async db =>
        {
            (await db.UserProfiles.SingleAsync(row => row.UserId == "ravi")).DepartmentId = SignedInHub.Quality;
            return await db.SaveChangesAsync();
        });
        using var asha = await hub.SignInAsync("asha");
        using var admin = await hub.SignInAsync("admin");
        using var ravi = await hub.SignInAsync("ravi");

        using var refused = await asha.PostAsJsonAsync(Sets, new { name = "For all", values = Values(), shared = true });
        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        Assert.Empty(await ListAsync(asha));

        using var shared = await admin.PostAsJsonAsync(Sets, new { name = "For all", values = Values(), shared = true });
        Assert.Equal(HttpStatusCode.OK, shared.StatusCode);
        var seen = Assert.Single(await ListAsync(asha));
        Assert.Equal("Meera Rao", seen.GetProperty("by").GetString());
        Assert.False(seen.GetProperty("mine").GetBoolean());
        Assert.False(seen.GetProperty("canChange").GetBoolean());
        var id = seen.GetProperty("id").GetString();

        Assert.Equal(HttpStatusCode.Forbidden, (await asha.DeleteAsync($"{Sets}/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await asha.PutAsJsonAsync($"{Sets}/{id}", new { name = "For all", values = Values() })).StatusCode);
        // The report isn't in Ravi's department, so neither it nor its shared sets exist for them.
        Assert.Equal(HttpStatusCode.NotFound, (await ravi.GetAsync("/api/reports/daily")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await ravi.PostAsJsonAsync(Sets, new { name = "Try", values = Values() })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await ravi.DeleteAsync($"{Sets}/{id}")).StatusCode);

        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync($"{Sets}/{id}")).StatusCode);
        Assert.Empty(await ListAsync(asha));
        var log = await hub.WithDbAsync(db => db.AuditEvents.Where(row => row.Kind.StartsWith("parameters")).OrderBy(row => row.Id).ToListAsync());
        Assert.Equal(["parameters-shared", "parameters-unshared"], log.Select(row => row.Kind));
        Assert.All(log, row => Assert.Equal(("Daily production", "For all", "admin"), (row.TargetName, row.Detail, row.ActorId)));
    }

    [Theory]
    [InlineData("@today", "@month-end", true)]
    // On the 1st this month's first day is after yesterday; saving must not depend on the day.
    [InlineData("@month-start", "@yesterday", true)]
    [InlineData("2026-12-01", "@7-days-ago", true)]
    [InlineData("@tomorrow", "@today", false)]
    [InlineData("@todayT06:00:00", "@today", false)]
    [InlineData("2026-02-30", "@today", false)]
    [InlineData("today", "@today", false)]
    public async Task OnlyDatesThatMeanSomethingAreSaved(string from, string to, bool accepted)
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        using var response = await asha.PostAsJsonAsync(Sets, new { name = "Dates", values = Values(from, to) });
        Assert.Equal(accepted ? HttpStatusCode.OK : HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public void AMovingDateSuitsItsParameterAndNeverReachesARun()
    {
        CrystalPrompt Prompt(string kind, bool range = false) => new("p", "P", kind, false, false, range, []);
        static Dictionary<string, JsonElement> Value(object value) => new() { ["p"] = JsonSerializer.SerializeToElement(value) };
        bool Saves(CrystalPrompt prompt, object value) => CrystalCatalog.ValidateValues([prompt], Value(value), moving: true).Count == 0;

        Assert.True(Saves(Prompt("DateTime"), "@yesterdayT06:00:00"));
        Assert.True(Saves(Prompt("DateTime"), "@yesterdayT06:00"));
        Assert.False(Saves(Prompt("DateTime"), "@yesterday"));
        Assert.False(Saves(Prompt("DateTime"), "@yesterdayT25:00"));
        Assert.False(Saves(Prompt("Date"), "@yesterday\n"));
        Assert.True(Saves(Prompt("Date", range: true), new { start = "@last-month-start", end = "@last-month-end" }));
        Assert.False(Saves(Prompt("Date", range: true), new { start = "2026-12-05", end = "2026-12-01" }));
        Assert.False(Saves(Prompt("Number"), "@today"));
        // A text parameter may hold anything, this included, and it stays text.
        Assert.True(Saves(Prompt("String"), "@today"));
        Assert.NotEmpty(CrystalCatalog.ValidateValues([Prompt("Date")], Value("@today")));
        Assert.NotEmpty(CrystalCatalog.ValidateValues([Prompt("Date", range: true)], Value(new { start = "@today", end = "@today" })));
    }

    [Fact]
    public async Task NamesValuesAndNumbersHaveLimits()
    {
        await using var hub = await StartAsync();
        using var asha = await hub.SignInAsync("asha");
        async Task<HttpStatusCode> TryAsync(object body) { using var response = await asha.PostAsJsonAsync(Sets, body); return response.StatusCode; }

        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(new { name = " ", values = Values() }));
        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(new { name = new string('a', 61), values = Values() }));
        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(new { name = "No values" }));
        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(new { name = "Unknown", values = new Dictionary<string, object> { ["Other"] = "1" } }));
        await hub.WithDbAsync(db =>
        {
            for (var index = 0; index < SavedSetEndpoints.MaxSets; index++)
                db.SavedSets.Add(new() { Id = Guid.NewGuid(), UserId = "asha", ReportId = "daily", Name = $"Set {index}", Values = "{}" });
            return db.SaveChangesAsync();
        });
        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(new { name = "One more", values = Values() }));

        // A change needs the CSRF token, and nothing works signed out.
        asha.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        Assert.Equal(HttpStatusCode.BadRequest, await TryAsync(new { name = "No token", values = Values() }));
        using var nobody = hub.Browser();
        Assert.Equal(HttpStatusCode.Unauthorized, (await nobody.PostAsJsonAsync(Sets, new { name = "x", values = Values() })).StatusCode);
    }

    [Fact]
    public void AFailedRunIsKeptWithACodeOnly()
    {
        Assert.Equal("timeout", RunFailure.Code(Results.StatusCode(504)));
        Assert.Equal("datasource-unavailable", RunFailure.Code(CrystalCatalog.Failure(502, "datasource-unavailable", "Server PLANT01 did not answer.")));
        Assert.Equal("report-engine", RunFailure.Code(Results.Problem("The report could not be generated.", statusCode: 502)));
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    private static Dictionary<string, object> Values(string from = "@yesterday", string to = "@yesterday") =>
        new() { ["Compnum"] = "50", ["From Date"] = from, ["To Date"] = to };

    private static async Task<JsonElement[]> ListAsync(HttpClient client) =>
        (await SignedInHub.JsonAsync(client, "/api/reports/daily")).GetProperty("sets").EnumerateArray().ToArray();

    /// <summary>The Printing department (Asha, the administrator) has both reports.</summary>
    private static async Task<SignedInHub> StartAsync()
    {
        var hub = await SignedInHub.StartAsync(services =>
        {
            services.RemoveAll<ICrystalReportCatalog>();
            services.AddSingleton<ICrystalReportCatalog, DailyCatalog>();
        });
        await hub.WithDbAsync(db =>
        {
            foreach (var report in new[] { "daily", "label" })
                db.DepartmentReports.Add(new(SignedInHub.Printing, report, DateTimeOffset.UtcNow, "admin"));
            return db.SaveChangesAsync();
        });
        return hub;
    }

    private sealed class DailyCatalog : ICrystalReportCatalog
    {
        private static readonly CrystalPrompt[] Prompts =
        [
            new("Compnum", "Compnum", "Number", false, false, false, []),
            new("From Date", "From Date", "Date", false, false, false, []),
            new("To Date", "To Date", "Date", false, false, false, []),
        ];
        public CrystalEntry[] Entries { get; } =
        [
            new("daily", "Daily production", "Production", "v1", Prompts, @"D:\Reports\Daily.rpt", @"D:\Reports", [], DateTime.UtcNow, "", "", []),
            new("label", "Label", "Labels", "v1", [], @"D:\Reports\Label.rpt", @"D:\Reports", [], DateTime.UtcNow, "", "", []),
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
            Func<RenderStep, Task>? onStep = null) => throw new NotSupportedException();
        public Task<string[]> NeedsSetupAsync(CrystalBinding[] connections, CancellationToken cancellation) => Task.FromResult(Array.Empty<string>());
    }
}
