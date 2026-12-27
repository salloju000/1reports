using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Claims;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage;

/// <summary>
/// The Diagnostics page, for Administrators: each part of 1Reports checked while they wait, with what is wrong as a code
/// the app words itself. Nothing here says a password, a connection string, a folder's path or an error's own text; those
/// stay in the server's log. Saved database logins are only tried when asked, one at a time, because a database may lock
/// a login that is refused again and again.
/// </summary>
internal static class DiagnosticEndpoints
{
    private const string Working = "working", Attention = "attention", Failed = "failed", Starting = "starting", Unknown = "unknown";
    private const int SlowMilliseconds = 1000, Listed = 50;
    /// <summary>The page waits 15 seconds for an answer; a part that takes longer than this is reported as such.</summary>
    private static readonly TimeSpan DatabaseLimit = TimeSpan.FromSeconds(8), EngineLimit = TimeSpan.FromSeconds(12);
    /// <summary>The folders are read every minute and the schedules every half; these are well past that.</summary>
    private static readonly TimeSpan ScanOverdue = TimeSpan.FromMinutes(20), LateAfter = TimeSpan.FromMinutes(10);

    internal static void MapDiagnostics(this WebApplication app)
    {
        var diagnostics = app.MapGroup("/api/admin/diagnostics").RequireAuthorization(AdminAccess.Administer);
        diagnostics.MapGet("", CheckAsync).RequireRateLimiting("diagnostics");
        diagnostics.MapPost("/databases/{id}", TestLoginAsync).RequireRateLimiting("sql-check");
    }

    private static async Task<IResult> CheckAsync(HubIdentityDb db, ICrystalReportCatalog catalog, IReportCredentialStore store,
        SystemMonitor monitor, ScheduleRunner runner, IConfiguration configuration, IWebHostEnvironment environment,
        TimeProvider clock, ILogger<SystemMonitor> logger, CancellationToken cancellation)
    {
        var now = clock.GetUtcNow();
        // The engine runs beside the database's checks, which take turns: they share one connection.
        var engine = EngineAsync(catalog, logger, cancellation);
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        limit.CancelAfter(DatabaseLimit);
        var answered = false;
        async Task<object> AskAsync(string part, Func<CancellationToken, Task<object>> ask, object otherwise)
        {
            try { return await ask(limit.Token); }
            catch (Exception error) when (!cancellation.IsCancellationRequested)
            {
                logger.LogWarning("Diagnostics: {Part} could not be checked ({Reason}).", part, error.GetType().Name);
                return otherwise;
            }
        }
        var database = await AskAsync("the Hub database", async token =>
        {
            var watch = Stopwatch.StartNew();
            await db.Roles.AsNoTracking().Select(row => row.Id).FirstOrDefaultAsync(token);
            var milliseconds = (int)Math.Max(1, watch.ElapsedMilliseconds);
            answered = true;
            var missing = await MissingTablesAsync(db, token);
            return new { state = missing.Length > 0 || milliseconds > SlowMilliseconds ? Attention : Working, milliseconds, missing };
        }, new { state = Failed, milliseconds = (int?)null, missing = Array.Empty<string>() });
        // Without the database there is no use in waiting for each of these in turn.
        if (!answered) await limit.CancelAsync();
        var unknown = new { state = Unknown };
        var logins = await AskAsync("the saved logins", token => LoginsAsync(catalog, store, token), unknown);
        var runs = await AskAsync("the report runs", token => RunsAsync(db, catalog, now, token), unknown);
        var schedules = await AskAsync("the scheduled reports", token => SchedulesAsync(db, catalog, runner, monitor, configuration, now, token), unknown);
        return Results.Ok(new
        {
            now, database, reports = Reports(catalog, now), engine = await engine, logins, runs, schedules,
            server = Server(catalog, monitor, environment),
        });
    }

    // ── The Hub database ─────────────────────────────────────────────────────

    /// <summary>
    /// The tables an update of the database still has to add or change. Each is asked for its columns, without reading
    /// a row, rather than looking up which updates were recorded: that record isn't readable with the site's own login.
    /// </summary>
    internal static async Task<string[]> MissingTablesAsync(HubIdentityDb db, CancellationToken cancellation)
    {
        if (!db.Database.IsSqlServer()) return [];
        var sql = db.GetService<ISqlGenerationHelper>();
        var missing = new List<string>();
        foreach (var table in db.Model.GetRelationalModel().Tables.OrderBy(table => table.Name, StringComparer.Ordinal))
        {
            // Both names come from the app's own model.
            var columns = string.Join(", ", table.Columns.Select(column => sql.DelimitIdentifier(column.Name)));
            var ask = $"SELECT TOP (0) {columns} FROM {sql.DelimitIdentifier(table.Name, table.Schema)}";
            try { await db.Database.ExecuteSqlRawAsync(ask, cancellation); }
            catch (SqlException error) when (error.Number is 207 or 208) { missing.Add(table.Name); }
            // It is there, but the site isn't allowed to read it: some of the sign-in tables are never used.
            catch (SqlException error) when (error.Number is 229 or 230) { }
        }
        return missing.ToArray();
    }

    // ── Reports ──────────────────────────────────────────────────────────────

    private static object Reports(ICrystalReportCatalog catalog, DateTimeOffset now)
    {
        var starting = catalog.Ready ? null : catalog.Reading;
        var folders = catalog.Roots().ToDictionary(root => root.Key, root => root.Category);
        var problems = catalog.Rejected.Select(text => Problem.Read(text, folders)).ToArray();
        var overdue = catalog.ScannedAt is { } scanned && now - scanned > ScanOverdue;
        return new
        {
            state = starting is not null || (!catalog.Ready && catalog.ScannedAt is null) ? Starting
                : !catalog.Ready ? Failed
                : problems.Length > 0 || overdue ? Attention
                : Working,
            count = catalog.Entries.Length, scannedAt = catalog.ScannedAt, starting, overdue,
            problemCount = problems.Length, problems = problems.Take(Listed),
        };
    }

    /// <summary>A folder (when <paramref name="File"/> is null) or a file that can't be used, and why, as a code.</summary>
    private sealed record Problem(string? Folder, string? File, string Reason)
    {
        /// <summary>From how the scan notes it: "folder/file: reason", "folder: reason" or a sentence.</summary>
        internal static Problem Read(string text, Dictionary<string, string> folders)
        {
            var parts = text.Split(": ", 2);
            if (parts.Length == 1) return new(null, null, text.StartsWith("Duplicate", StringComparison.Ordinal) ? "duplicates" : "worker-missing");
            var place = parts[0].Split('/', 2);
            var folder = folders.GetValueOrDefault(place[0], place[0]);
            return place.Length == 1
                ? new(folder, null, parts[1] switch
                {
                    nameof(UnauthorizedAccessException) => "folder-denied",
                    nameof(DirectoryNotFoundException) => "folder-missing",
                    _ => "folder-invalid",
                })
                : new(folder, place[1], parts[1] switch
                {
                    nameof(UnauthorizedAccessException) => "denied",
                    nameof(IOException) => "in-use",
                    nameof(OperationCanceledException) or nameof(TaskCanceledException) => "timeout",
                    _ when parts[1].StartsWith("rebuild", StringComparison.Ordinal) => "worker-outdated",
                    _ => "unreadable",
                });
        }
    }

    // ── The report engine ────────────────────────────────────────────────────

    /// <summary>Has the engine read the smallest published report, as the scan does; no database is involved.</summary>
    private static async Task<object> EngineAsync(ICrystalReportCatalog catalog, ILogger logger, CancellationToken cancellation)
    {
        static object Found(string state, string? reason = null, int? milliseconds = null) => new { state, reason, milliseconds };
        var entries = catalog.Entries;
        if (entries.Length == 0)
        {
            if (!catalog.Ready && (catalog.Reading is not null || catalog.ScannedAt is null)) return Found(Starting);
            return catalog.Rejected.Any(text => Problem.Read(text, []).Reason == "worker-missing") ? Found(Failed, "worker-missing")
                : Found(Unknown, "no-reports");
        }
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        limit.CancelAfter(EngineLimit);
        byte[] template;
        try { template = await File.ReadAllBytesAsync(entries.MinBy(entry => Size(entry.Path))!.Path, limit.Token); }
        catch (Exception error) when (!cancellation.IsCancellationRequested)
        {
            logger.LogWarning("Diagnostics: no report file could be read ({Reason}).", error.GetType().Name);
            return Found(Unknown, "no-reports");
        }
        try
        {
            var watch = Stopwatch.StartNew();
            await catalog.InspectAsync(template, limit.Token);
            return Found(Working, null, (int)Math.Max(1, watch.ElapsedMilliseconds));
        }
        catch (Exception error) when (!cancellation.IsCancellationRequested)
        {
            logger.LogWarning("Diagnostics: the report engine could not read a report ({Reason}).", error.GetType().Name);
            return Found(Failed, error switch
            {
                InvalidOperationException or Win32Exception => "worker-missing",
                InvalidDataException { Message: CrystalCatalog.OutdatedWorker } => "worker-outdated",
                OperationCanceledException => "timeout",
                _ => "worker-error",
            });
        }
    }

    private static long Size(string path)
    {
        var file = new FileInfo(path);
        return file.Exists ? file.Length : long.MaxValue;
    }

    // ── Report databases ─────────────────────────────────────────────────────

    private static async Task<object> LoginsAsync(ICrystalReportCatalog catalog, IReportCredentialStore store, CancellationToken cancellation)
    {
        var used = catalog.Entries.SelectMany(entry => entry.Connections.Select(connection => (connection, entry.Id)))
            .GroupBy(item => item.connection.Id).ToArray();
        var saved = (await store.ListAsync(cancellation)).Select(row => row.ConnectionId).ToHashSet();
        var usable = await store.GetAsync(used.Select(group => group.Key), cancellation);
        var databases = used.Select(group =>
        {
            var connection = group.First().connection;
            var status = connection.Authentication switch
            {
                "integrated" or "stored" => "server",
                "saved" when usable.ContainsKey(connection.Id) => "saved",
                // Saved, but the key that protects it is gone, for example after moving to another server.
                "saved" => saved.Contains(connection.Id) ? "unreadable" : "needs-login",
                _ => "unconfigured",
            };
            return new { connection.Id, connection.Label, status, reports = group.Select(item => item.Id).Distinct().Count() };
        }).OrderBy(row => row.status is "saved" or "server").ThenBy(row => row.Label, StringComparer.OrdinalIgnoreCase).ToArray();
        // Which databases there are is only known once the reports have been read.
        if (databases.Length == 0 && !catalog.Ready) return new { state = Starting, databases };
        return new { state = databases.Any(row => row.status is not ("saved" or "server")) ? Attention : Working, databases };
    }

    /// <summary>
    /// Signs in to one report database with its saved login. Limited like every other sign-in to a database, and answered
    /// with a code whether or not it was accepted: the test itself worked.
    /// </summary>
    private static async Task<IResult> TestLoginAsync(string id, HttpContext context, IAntiforgery antiforgery,
        ICrystalReportCatalog catalog, IReportCredentialStore store, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var entry = catalog.Entries.FirstOrDefault(item => item.Connections.Any(connection => connection.Id == id));
        if (entry is null) return Results.NotFound();
        if (!(await store.GetAsync([id], cancellation)).TryGetValue(id, out var login)) return Results.NotFound();
        byte[] template;
        try { template = await File.ReadAllBytesAsync(entry.Path, cancellation); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return Results.NotFound(); }
        var refused = await catalog.VerifyAsync(template, entry.Connections.First(connection => connection.Id == id), login,
            context.User.FindFirstValue(ClaimTypes.NameIdentifier)!, cancellation);
        return Results.Ok(new
        {
            result = refused is null ? "accepted"
                : refused is ProblemHttpResult problem && problem.ProblemDetails.Extensions.TryGetValue("code", out var code) && code is string known
                    ? problem.StatusCode == StatusCodes.Status504GatewayTimeout ? "timeout" : known
                // Every place for a report is taken.
                : "busy",
        });
    }

    // ── Report runs ──────────────────────────────────────────────────────────

    private static async Task<object> RunsAsync(HubIdentityDb db, ICrystalReportCatalog catalog, DateTimeOffset now, CancellationToken cancellation)
    {
        var since = now.AddHours(-24);
        var recent = db.ReportEvents.AsNoTracking().Where(row => row.At >= since);
        var completed = await recent.CountAsync(row => row.Kind == "run-completed", cancellation);
        var failures = await recent.Where(row => row.Kind == "run-failed").GroupBy(row => new { row.ReportId, row.Reason })
            .Select(group => new Failure(group.Key.ReportId, group.Key.Reason, group.Count(), group.Max(row => row.At)))
            .ToArrayAsync(cancellation);
        return new
        {
            state = failures.Length > 0 ? Attention : Working, completed, failed = failures.Sum(row => row.Count),
            failures = Named(failures, catalog),
        };
    }

    private sealed record Failure(string ReportId, string? Reason, int Count, DateTimeOffset LastAt);

    /// <summary>The most frequent first. A report that is no longer published has no name.</summary>
    private static object[] Named(Failure[] failures, ICrystalReportCatalog catalog)
    {
        var names = catalog.Entries.ToDictionary(entry => entry.Id, entry => entry.Name);
        return failures.OrderByDescending(row => row.Count).ThenByDescending(row => row.LastAt).Take(Listed)
            .Select(row => (object)new { name = names.GetValueOrDefault(row.ReportId), row.Reason, row.Count, row.LastAt }).ToArray();
    }

    // ── Scheduled reports ────────────────────────────────────────────────────

    private static async Task<object> SchedulesAsync(HubIdentityDb db, ICrystalReportCatalog catalog, ScheduleRunner runner,
        SystemMonitor monitor, IConfiguration configuration, DateTimeOffset now, CancellationToken cancellation)
    {
        var late = now - LateAfter;
        var since = now.AddHours(-24);
        // As the scheduler itself judges a run that was cut off.
        var longest = CrystalCatalog.RenderTimeout(configuration) + TimeSpan.FromMinutes(5);
        var cutOff = now - longest;
        var total = await db.Schedules.CountAsync(cancellation);
        var behind = await db.Schedules.CountAsync(row => row.NextRunAt < late, cancellation)
            + await db.ScheduledRuns.CountAsync(row => row.Status == ScheduledRunStatus.Waiting && row.NotBefore < late, cancellation);
        var stuck = await db.ScheduledRuns.CountAsync(row => row.Status == ScheduledRunStatus.Running && row.StartedAt < cutOff, cancellation);
        var failed = await (from run in db.ScheduledRuns.AsNoTracking()
            where run.Status == ScheduledRunStatus.Failed && run.FinishedAt >= since
            join schedule in db.Schedules on run.ScheduleId equals schedule.Id
            select new { schedule.ReportId, run.Reason, run.FinishedAt }).ToArrayAsync(cancellation);
        var failures = failed.GroupBy(row => (row.ReportId, row.Reason))
            .Select(group => new Failure(group.Key.ReportId, group.Key.Reason, group.Count(), group.Max(row => row.FinishedAt!.Value))).ToArray();
        // One report can keep the scheduler busy for as long as a run may take.
        var overdue = catalog.Ready && now - (runner.LastCheckedAt ?? monitor.StartedAt) > longest;
        return new
        {
            // Nothing is made before the reports can be read, so being late then is no fault of the scheduler.
            state = !catalog.Ready ? Starting : overdue ? Failed : behind + stuck + failed.Length > 0 ? Attention : Working,
            total, late = behind, stuck, failed = failed.Length, overdue, lastCheckedAt = runner.LastCheckedAt,
            failures = Named(failures, catalog),
        };
    }

    // ── The server ───────────────────────────────────────────────────────────

    private static object Server(ICrystalReportCatalog catalog, SystemMonitor monitor, IWebHostEnvironment environment)
    {
        var disks = catalog.Roots().Select(root => root.Path).Append(environment.ContentRootPath).Append(Path.GetTempPath())
            .Select(Disk).OfType<DriveInfo>().DistinctBy(drive => drive.Name).OrderBy(drive => drive.Name, StringComparer.Ordinal)
            .Select(drive => new { name = drive.Name.TrimEnd('\\'), freeBytes = drive.AvailableFreeSpace, totalBytes = drive.TotalSize,
                state = DiskState(drive.AvailableFreeSpace) }).ToArray();
        return new
        {
            state = disks.Any(disk => disk.state == Failed) ? Failed : disks.Any(disk => disk.state == Attention) ? Attention : Working,
            version = SystemMonitor.Release.Version, builtAt = SystemMonitor.Release.BuiltAt, startedAt = monitor.StartedAt,
            runtime = RuntimeInformation.FrameworkDescription, memoryBytes = Environment.WorkingSet, disks,
        };
    }

    /// <summary>Every report run writes temporary files, and the first thing a full disk stops is the reports.</summary>
    internal static string DiskState(long free) => free < 200L << 20 ? Failed : free < 5L << 30 ? Attention : Working;

    /// <summary>The drive a folder is on; null for a network folder, whose space can't be asked for this way.</summary>
    private static DriveInfo? Disk(string path)
    {
        try
        {
            var drive = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(path))!);
            return drive.IsReady ? drive : null;
        }
        catch (Exception error) when (error is ArgumentException or IOException or UnauthorizedAccessException) { return null; }
    }
}
