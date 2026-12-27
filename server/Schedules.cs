using System.Diagnostics;
using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;

/// <summary>When a schedule runs, worked out on the calendar of the person who made it.</summary>
internal static class ScheduleTime
{
    internal const string Daily = "daily", Weekly = "weekly", Monthly = "monthly";

    /// <summary>Whether the day fits: none for daily, 0 (Sunday) to 6 for weekly, 1 to 31 for monthly.</summary>
    internal static bool Fits(string? frequency, int day) => frequency switch
    {
        Daily => day == 0,
        Weekly => day is >= 0 and <= 6,
        Monthly => day is >= 1 and <= 31,
        _ => false,
    };

    /// <summary>The first time after this moment. Day 31 is the last day of any month.</summary>
    internal static DateTimeOffset Next(HubSchedule schedule, TimeZoneInfo zone, DateTimeOffset after)
    {
        for (var date = Day(after, zone); ; date = date.AddDays(1))
        {
            var falls = schedule.Frequency switch
            {
                Weekly => (int)date.DayOfWeek == schedule.Day,
                Monthly => date.Day == Math.Min(schedule.Day, DateTime.DaysInMonth(date.Year, date.Month)),
                _ => true,
            };
            if (!falls) continue;
            var local = date.ToDateTime(TimeOnly.MinValue).AddMinutes(schedule.Minutes);
            var at = new DateTimeOffset(local, zone.GetUtcOffset(local)).ToUniversalTime();
            if (at > after) return at;
        }
    }

    internal static DateOnly Day(DateTimeOffset at, TimeZoneInfo zone) => DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(at, zone).DateTime);

    /// <summary>The browser's time zone, or the server's when it has none that is known here.</summary>
    internal static TimeZoneInfo Zone(string? id, TimeProvider clock) =>
        id is { Length: > 0 and <= HubSchedule.MaxTimeZone } && TimeZoneInfo.TryFindSystemTimeZoneById(id, out var zone) ? zone : clock.LocalTimeZone;
}

/// <summary>Reports people have made for them every day, week or month. A schedule and its reports are their owner's alone.</summary>
internal static class ScheduleEndpoints
{
    internal const int MaxSchedules = 20;

    internal static void MapSchedules(this WebApplication app)
    {
        var schedules = app.MapGroup("/api/schedules")
            .RequireAuthorization(policy => policy.RequireAuthenticatedUser().RequireClaim(ClaimTypes.NameIdentifier));
        var limit = new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(CrystalEndpoints.MaxRenderRequestBytes);
        schedules.MapGet("", ListAsync);
        schedules.MapGet("/new", NewAsync);
        schedules.MapPost("", CreateAsync).WithMetadata(limit);
        schedules.MapPut("/{id:guid}", ChangeAsync).WithMetadata(limit);
        schedules.MapDelete("/{id:guid}", RemoveAsync);
        schedules.MapPost("/{id:guid}/run", RunAsync);
        schedules.MapGet("/runs/{runId:guid}/file", OpenAsync);
    }

    internal sealed record ScheduleRequest(string? ReportId, Dictionary<string, JsonElement>? Values, string? Frequency, int? Day,
        string? Time, string? TimeZone);

    private static string User(HttpContext context) => context.User.FindFirstValue(ClaimTypes.NameIdentifier)!;

    private static async Task<IResult> ListAsync(HttpContext context, ICrystalReportCatalog catalog, HubIdentityDb db, CancellationToken cancellation)
    {
        // Without the catalog every report would look like one the person has lost.
        if (!catalog.Ready) return Unavailable();
        var user = User(context);
        var visible = (await ReportAccess.VisibleAsync(context, catalog, db, cancellation)).ToDictionary(entry => entry.Id);
        var schedules = await db.Schedules.AsNoTracking().Where(row => row.UserId == user).ToArrayAsync(cancellation);
        var runs = (await db.ScheduledRuns.AsNoTracking()
            .Where(row => db.Schedules.Any(schedule => schedule.Id == row.ScheduleId && schedule.UserId == user))
            .ToArrayAsync(cancellation)).ToLookup(row => row.ScheduleId);
        return Results.Ok(schedules
            .Select(row => (Row: row, Entry: visible.GetValueOrDefault(row.ReportId)))
            .OrderBy(item => item.Entry is null).ThenBy(item => item.Entry?.Name, StringComparer.OrdinalIgnoreCase).ThenBy(item => item.Row.CreatedAt)
            .Select(item => new
            {
                item.Row.Id, item.Row.ReportId, reportName = item.Entry?.Name, category = item.Entry?.Category,
                item.Row.Frequency, item.Row.Day,
                time = TimeOnly.MinValue.AddMinutes(item.Row.Minutes).ToString("HH:mm", CultureInfo.InvariantCulture),
                item.Row.NextRunAt,
                values = JsonSerializer.Deserialize<JsonElement>(item.Row.Values),
                // What the values need to be read out in words.
                prompts = (item.Entry?.Prompts ?? []).Select(prompt => new { prompt.Name, prompt.Label, prompt.Kind, prompt.Multiple, prompt.Range }),
                runs = runs[item.Row.Id].OrderByDescending(run => run.DueAt).Select(run => new
                {
                    run.Id, at = run.FinishedAt ?? run.DueAt, status = run.Status == ScheduledRunStatus.Running ? ScheduledRunStatus.Waiting : run.Status,
                    run.Reason, opened = run.OpenedAt is not null,
                    values = run.Values is null ? (JsonElement?)null : JsonSerializer.Deserialize<JsonElement>(run.Values),
                }),
            }));
    }

    /// <summary>How many scheduled reports have one ready that hasn't been opened, for the sidebar.</summary>
    private static async Task<IResult> NewAsync(HttpContext context, HubIdentityDb db, CancellationToken cancellation)
    {
        var user = User(context);
        return Results.Ok(new
        {
            count = await db.Schedules.CountAsync(schedule => schedule.UserId == user && db.ScheduledRuns.Any(run =>
                run.ScheduleId == schedule.Id && run.Status == ScheduledRunStatus.Ready && run.OpenedAt == null), cancellation),
        });
    }

    private static async Task<IResult> CreateAsync(ScheduleRequest request, HttpContext context, IAntiforgery antiforgery,
        ICrystalReportCatalog catalog, HubIdentityDb db, TimeProvider clock, ScheduleRunner runner, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var user = User(context);
        if (await db.Schedules.CountAsync(row => row.UserId == user, cancellation) >= MaxSchedules)
            return Conflict($"You have {MaxSchedules} scheduled reports. Remove one first.");
        var schedule = new HubSchedule
        {
            Id = Guid.NewGuid(), UserId = user, ReportId = request.ReportId ?? "", Values = "", Frequency = "", TimeZone = "", CreatedAt = clock.GetUtcNow(),
        };
        if (await ApplyAsync(schedule, request, context, catalog, db, clock, cancellation) is { } refused) return refused;
        db.Schedules.Add(schedule);
        // One right away, so a mistake in the parameters shows now and not tomorrow morning.
        db.ScheduledRuns.Add(HubScheduledRun.For(schedule, clock.GetUtcNow()));
        await db.SaveChangesAsync(cancellation);
        runner.Wake();
        return Results.Ok(new { schedule.Id });
    }

    private static async Task<IResult> ChangeAsync(Guid id, ScheduleRequest request, HttpContext context, IAntiforgery antiforgery,
        ICrystalReportCatalog catalog, HubIdentityDb db, TimeProvider clock, ScheduleRunner runner, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        if (await FindAsync(id, context, db, cancellation) is not { } schedule) return Results.NotFound();
        var before = schedule.Values;
        if (await ApplyAsync(schedule, request, context, catalog, db, clock, cancellation) is { } refused) return refused;
        // Another one now only when it would be a different report.
        if (schedule.Values != before) await QueueAsync(schedule, db, clock, cancellation);
        if (!await SavedAsync(db, cancellation)) return Conflict("This schedule was running just now. Try again.");
        runner.Wake();
        return Results.Ok(new { schedule.Id });
    }

    private static async Task<IResult> RemoveAsync(Guid id, HttpContext context, IAntiforgery antiforgery, HubIdentityDb db,
        CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        if (await FindAsync(id, context, db, cancellation) is not { } schedule) return Results.NotFound();
        db.Schedules.Remove(schedule);
        return await SavedAsync(db, cancellation) ? Results.NoContent() : Conflict("This schedule was running just now. Try again.");
    }

    /// <summary>Makes the report once more now, after one that failed.</summary>
    private static async Task<IResult> RunAsync(Guid id, HttpContext context, IAntiforgery antiforgery, HubIdentityDb db,
        TimeProvider clock, ScheduleRunner runner, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        if (await FindAsync(id, context, db, cancellation) is not { } schedule) return Results.NotFound();
        await QueueAsync(schedule, db, clock, cancellation);
        // False when the runner has just taken the waiting one, which is what was asked for.
        await SavedAsync(db, cancellation);
        runner.Wake();
        return Results.NoContent();
    }

    /// <summary>A report that was made for this person. They must still be able to open it, and to run it.</summary>
    private static async Task<IResult> OpenAsync(Guid runId, HttpContext context, ICrystalReportCatalog catalog, HubIdentityDb db,
        TimeProvider clock, CancellationToken cancellation)
    {
        if (!catalog.Ready) return Unavailable();
        var run = await db.ScheduledRuns.FirstOrDefaultAsync(row => row.Id == runId && row.Status == ScheduledRunStatus.Ready, cancellation);
        if (run is null || await FindAsync(run.ScheduleId, context, db, cancellation) is not { } schedule
            || await ReportAccess.FindAsync(schedule.ReportId, context, catalog, db, cancellation) is null) return Results.NotFound();
        if (!await ReportAccess.MayRunAsync(context, db, cancellation)) return Restricted();
        var file = await db.ScheduledFiles.AsNoTracking().FirstOrDefaultAsync(row => row.RunId == runId, cancellation);
        if (file is null) return Results.NotFound();
        // The older ones count as seen too: the sidebar tells about reports, not about every day of a holiday.
        var now = clock.GetUtcNow();
        foreach (var seen in await db.ScheduledRuns.Where(row => row.ScheduleId == run.ScheduleId && row.DueAt <= run.DueAt
                     && row.Status == ScheduledRunStatus.Ready && row.OpenedAt == null).ToArrayAsync(cancellation))
            seen.OpenedAt = now;
        // Removed or cleared away in another window meanwhile: they still get the file they asked for.
        await SavedAsync(db, cancellation);
        return Results.File(file.Content, "application/pdf");
    }

    /// <summary>Checks what was asked for and puts it in the schedule; the answer to give when it can't be.</summary>
    private static async Task<IResult?> ApplyAsync(HubSchedule schedule, ScheduleRequest request, HttpContext context, ICrystalReportCatalog catalog,
        HubIdentityDb db, TimeProvider clock, CancellationToken cancellation)
    {
        if (!catalog.Ready) return Unavailable();
        if (await ReportAccess.FindAsync(schedule.ReportId, context, catalog, db, cancellation) is not { } entry) return Results.NotFound();
        if (!await ReportAccess.MayRunAsync(context, db, cancellation)) return Restricted();
        if ((await catalog.NeedsSetupAsync(entry.Connections, cancellation)).Length > 0)
            return Conflict("This report isn't ready yet. An administrator still needs to connect it to its database.");
        if (!ScheduleTime.Fits(request.Frequency, request.Day ?? 0)) return Problem("day", "Choose when to make the report.");
        if (!TimeOnly.TryParseExact(request.Time, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var time))
            return Problem("time", "Enter a time.");
        var submitted = request.Values ?? [];
        if (CrystalCatalog.ValidateValues(entry.Prompts, submitted, moving: true).Count > 0)
            return Problem("values", "Check the report's parameters, then try again.");
        var values = JsonSerializer.Serialize(submitted);
        if (values.Length > SavedSetEndpoints.MaxValues) return Problem("values", "There are too many values to save.");
        var zone = ScheduleTime.Zone(request.TimeZone, clock);
        (schedule.Values, schedule.Frequency, schedule.Day, schedule.Minutes, schedule.TimeZone) =
            (values, request.Frequency!, request.Day ?? 0, time.Hour * 60 + time.Minute, zone.Id);
        schedule.NextRunAt = ScheduleTime.Next(schedule, zone, clock.GetUtcNow());
        return null;
    }

    /// <summary>Adds a run for now, unless one is already on its way.</summary>
    private static async Task QueueAsync(HubSchedule schedule, HubIdentityDb db, TimeProvider clock, CancellationToken cancellation)
    {
        // One that is being made has the old values, so it doesn't count. One that waits to be tried again starts afresh.
        var waiting = await db.ScheduledRuns.FirstOrDefaultAsync(row => row.ScheduleId == schedule.Id
            && row.Status == ScheduledRunStatus.Waiting, cancellation);
        if (waiting is null) db.ScheduledRuns.Add(HubScheduledRun.For(schedule, clock.GetUtcNow()));
        else (waiting.NotBefore, waiting.Attempts) = (clock.GetUtcNow(), 0);
    }

    /// <summary>Someone else's schedule is as good as missing, for administrators too.</summary>
    private static Task<HubSchedule?> FindAsync(Guid id, HttpContext context, HubIdentityDb db, CancellationToken cancellation)
    {
        var user = User(context);
        return db.Schedules.FirstOrDefaultAsync(row => row.Id == id && row.UserId == user, cancellation);
    }

    /// <summary>False when the runner, or another window, changed the same row at that moment.</summary>
    private static async Task<bool> SavedAsync(HubIdentityDb db, CancellationToken cancellation)
    {
        try { await db.SaveChangesAsync(cancellation); return true; }
        catch (DbUpdateConcurrencyException) { return false; }
    }

    private static IResult Unavailable() => Results.Problem("The report catalog is unavailable.", statusCode: 503);
    private static IResult Conflict(string message) => Results.Problem(message, statusCode: StatusCodes.Status409Conflict);
    private static IResult Restricted() => Results.Problem("An administrator has stopped your account running reports.",
        statusCode: StatusCodes.Status403Forbidden, extensions: new Dictionary<string, object?> { ["code"] = "account-restricted" });
    private static IResult Problem(string field, string message) =>
        Results.ValidationProblem(new Dictionary<string, string[]> { [field] = [message] });
}

/// <summary>
/// Makes the scheduled reports. Twice a minute it looks for schedules that are due and makes their reports one after
/// another, so it never takes more than one of the report engine's places. What is due is in the database, so a report
/// missed while the app was stopped is made once it runs again.
/// </summary>
internal sealed class ScheduleRunner(IServiceScopeFactory scopes, ICrystalReportCatalog catalog, IConfiguration configuration,
    TimeProvider clock, ILogger<ScheduleRunner> logger) : BackgroundService
{
    internal static readonly TimeSpan Every = TimeSpan.FromSeconds(30), RetryAfter = TimeSpan.FromMinutes(5), Keep = TimeSpan.FromDays(30);
    internal const int MaxAttempts = 2;
    private readonly SemaphoreSlim wake = new(0, 1), gate = new(1, 1);
    private DateTimeOffset tidied;
    private long lastChecked;

    /// <summary>When it last looked for reports to make, or finished one, without an error; null when it hasn't yet.</summary>
    internal DateTimeOffset? LastCheckedAt =>
        Interlocked.Read(ref lastChecked) is > 0 and var ticks ? new DateTimeOffset(ticks, TimeSpan.Zero) : null;

    /// <summary>Looks now rather than at the next turn.</summary>
    internal void Wake()
    {
        try { wake.Release(); }
        catch (SemaphoreFullException) { /* already asked */ }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            await CheckAsync(stoppingToken);
            await wake.WaitAsync(Every, stoppingToken);
        }
    }

    internal async Task CheckAsync(CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            if (!catalog.Ready) return;
            await QueueDueAsync(cancellation);
            do Interlocked.Exchange(ref lastChecked, clock.GetUtcNow().UtcTicks);
            while (await RunNextAsync(cancellation));
            if (clock.GetUtcNow() - tidied >= TimeSpan.FromHours(1)) await TidyAsync(cancellation);
        }
        catch (Exception error) when (!cancellation.IsCancellationRequested)
        {
            logger.LogWarning("The scheduled reports could not be checked ({Reason}).", error.GetType().Name);
        }
        finally { gate.Release(); }
    }

    /// <summary>Adds a run for each schedule whose time has come, and moves the schedule on to its next one.</summary>
    private async Task QueueDueAsync(CancellationToken cancellation)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
        var now = clock.GetUtcNow();
        foreach (var schedule in await db.Schedules.Where(row => row.NextRunAt <= now).ToArrayAsync(cancellation))
        {
            var zone = ScheduleTime.Zone(schedule.TimeZone, clock);
            // Several missed ones become one: the latest.
            var due = schedule.NextRunAt;
            for (var next = ScheduleTime.Next(schedule, zone, due); next <= now; next = ScheduleTime.Next(schedule, zone, due)) due = next;
            schedule.NextRunAt = ScheduleTime.Next(schedule, zone, now);
            var run = HubScheduledRun.For(schedule, due);
            db.ScheduledRuns.Add(run);
            try { await db.SaveChangesAsync(cancellation); }
            catch (DbUpdateException)
            {
                // Another copy of the app took it (IIS overlaps two while restarting), or its owner just changed it.
                db.Entry(run).State = EntityState.Detached;
                db.Entry(schedule).State = EntityState.Detached;
            }
        }
    }

    /// <summary>Makes the report that has waited longest. False when there is none to make now.</summary>
    private async Task<bool> RunNextAsync(CancellationToken cancellation)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
        var now = clock.GetUtcNow();
        // One still marked as running long after any run would have ended was cut off when the app stopped.
        var cutOff = now - CrystalCatalog.RenderTimeout(configuration) - TimeSpan.FromMinutes(5);
        var run = await db.ScheduledRuns.Where(row => row.Status == ScheduledRunStatus.Waiting && row.NotBefore <= now
            || row.Status == ScheduledRunStatus.Running && row.StartedAt < cutOff).OrderBy(row => row.NotBefore).FirstOrDefaultAsync(cancellation);
        if (run is null) return false;
        var schedule = await db.Schedules.AsNoTracking().FirstOrDefaultAsync(row => row.Id == run.ScheduleId, cancellation);
        if (schedule is null) return false;
        (run.Status, run.StartedAt, run.Attempts) = (ScheduledRunStatus.Running, now, run.Attempts + 1);
        if (!await SavedAsync(db, cancellation)) return true;

        var (file, reason, again) = await MakeAsync(db, schedule, run, cancellation);
        // Both places are taken by people: they go first, and this wasn't an attempt.
        if (reason == Busy) (run.Status, run.Attempts) = (ScheduledRunStatus.Waiting, run.Attempts - 1);
        else if (file is not null)
        {
            (run.Status, run.Reason, run.FinishedAt) = (ScheduledRunStatus.Ready, null, clock.GetUtcNow());
            db.ScheduledFiles.Add(new HubScheduledFile { RunId = run.Id, Content = file });
        }
        else if (again && run.Attempts < MaxAttempts)
            (run.Status, run.Reason, run.NotBefore) = (ScheduledRunStatus.Waiting, reason, clock.GetUtcNow() + RetryAfter);
        else (run.Status, run.Reason, run.FinishedAt) = (ScheduledRunStatus.Failed, reason, clock.GetUtcNow());
        // Not saved when the schedule was removed while its report was being made.
        await SavedAsync(db, cancellation);
        return reason != Busy;
    }

    private const string Busy = "busy";

    /// <summary>The PDF; or why there is none, and whether trying again could help.</summary>
    private async Task<(byte[]? File, string? Reason, bool Again)> MakeAsync(HubIdentityDb db, HubSchedule schedule, HubScheduledRun run,
        CancellationToken cancellation)
    {
        var started = Stopwatch.GetTimestamp();
        try
        {
            var (entry, refused) = await ReportAccess.FindForAsync(schedule.UserId, schedule.ReportId, catalog, db, clock.GetUtcNow(), cancellation);
            // A file that was slow to read while the app started is back in the list after a later scan.
            if (entry is null) return (null, refused, refused == ReportAccess.Missing);
            var day = ScheduleTime.Day(run.DueAt, ScheduleTime.Zone(schedule.TimeZone, clock));
            var values = MovingDate.Resolve(entry.Prompts, JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(schedule.Values)!, day);
            run.Values = JsonSerializer.Serialize(values);
            if (CrystalCatalog.ValidateValues(entry.Prompts, values).Count > 0) return (null, "parameters-changed", false);
            var result = await catalog.RenderAsync(entry, new CrystalRequest(entry.Version, values, run.Id), schedule.UserId, cancellation);
            if (result is FileContentHttpResult file)
            {
                logger.LogInformation("Scheduled report {ReportId} made in {Seconds} s.", entry.Id, (int)Stopwatch.GetElapsedTime(started).TotalSeconds);
                return (file.FileContents.ToArray(), null, false);
            }
            return RenderStream.StatusOf(result) == StatusCodes.Status429TooManyRequests ? (null, Busy, true) : (null, RunFailure.Code(result), true);
        }
        catch (Exception error) when (!cancellation.IsCancellationRequested)
        {
            logger.LogWarning("Scheduled report {ReportId} failed ({Reason}).", schedule.ReportId, error.GetType().Name);
            return (null, "report-engine", true);
        }
    }

    /// <summary>Clears away what is older than people were told it is kept.</summary>
    private async Task TidyAsync(CancellationToken cancellation)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
        var now = clock.GetUtcNow();
        var oldest = now - Keep;
        // The files go with their runs, without being read.
        db.ScheduledRuns.RemoveRange(await db.ScheduledRuns.Where(row => row.DueAt < oldest).ToArrayAsync(cancellation));
        await SavedAsync(db, cancellation);
        tidied = now;
    }

    private static async Task<bool> SavedAsync(HubIdentityDb db, CancellationToken cancellation)
    {
        try { await db.SaveChangesAsync(cancellation); return true; }
        catch (DbUpdateException) { return false; }
    }
}
