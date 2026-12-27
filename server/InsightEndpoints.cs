using System.Security.Claims;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// For the administration roles: the dashboard (how much 1Reports is used and whether it is well), the security page,
/// and the alerts behind the bell. Reading them changes nothing; only an Administrator marks an alert as reviewed.
/// </summary>
internal static class InsightEndpoints
{
    /// <summary>Someone who has not signed in for this long counts as inactive.</summary>
    internal static readonly TimeSpan InactiveAfter = TimeSpan.FromDays(30);
    private static readonly TimeSpan SecurityPeriod = TimeSpan.FromDays(7);
    private static readonly int[] Ranges = [7, 30, 90];
    private const int MaxAlerts = 50, ReviewedShown = 10, FailuresShown = 20, EventsShown = 6;

    internal static void MapInsight(this WebApplication app)
    {
        var view = app.MapGroup("/api/admin").RequireAuthorization(AdminAccess.View);
        view.MapGet("/overview", OverviewAsync);
        view.MapGet("/security", SecurityAsync);
        view.MapGet("/alerts", AlertsAsync);
        app.MapPost("/api/admin/alerts/{id:long}/review", ReviewAsync).RequireAuthorization(AdminAccess.Administer);
    }

    // ── Dashboard ────────────────────────────────────────────────────────────

    private sealed record Day(DateOnly Date, int SignIns, int People, int Failed, int Total);

    /// <summary>
    /// People, sign-ins and system health. <paramref name="offset"/> is the viewer's time zone as minutes ahead of
    /// UTC, so a day here is the viewer's day.
    /// </summary>
    private static async Task<IResult> OverviewAsync(int? days, int? offset, HubIdentityDb db, HubSessions sessions,
        SystemMonitor monitor, ICrystalReportCatalog catalog, CancellationToken cancellation)
    {
        var range = days ?? 30;
        if (!Ranges.Contains(range))
            return Results.ValidationProblem(new Dictionary<string, string[]> { ["days"] = ["Choose 7, 30 or 90 days."] });
        var ahead = TimeSpan.FromMinutes(Math.Clamp(offset ?? 0, -14 * 60, 14 * 60));
        var now = sessions.Now;
        DateOnly DayOf(DateTimeOffset at) => DateOnly.FromDateTime(at.ToOffset(ahead).DateTime);
        var today = DayOf(now);
        var first = today.AddDays(1 - range);
        var since = new DateTimeOffset(first.ToDateTime(TimeOnly.MinValue), ahead).ToUniversalTime();

        // People.
        var accounts = await db.Users.AsNoTracking()
            .Select(row => new { row.Id, row.LockoutEnd, Invited = row.PasswordHash == null }).ToListAsync(cancellation);
        var profiles = await db.UserProfiles.AsNoTracking()
            .Select(row => new { row.UserId, row.CreatedAt, row.SuspendedUntil, row.Restricted })
            .ToDictionaryAsync(row => row.UserId, cancellation);
        var used = await PeopleEndpoints.LastUsedAsync(db, cancellation);
        var enabled = accounts.Where(row => row.LockoutEnd != EmployeeAdministration.DisabledUntil).ToArray();
        bool Recently(string id) => used.TryGetValue(id, out var at) && now - at < InactiveAfter;
        var created = accounts.Select(row => profiles.GetValueOrDefault(row.Id)?.CreatedAt).ToArray();
        var open = await db.UserSessions.AsNoTracking().Where(row => row.EndedAt == null && row.ExpiresAt > now)
            .ToArrayAsync(cancellation);

        // Sign-ins, day by day.
        var signIns = await db.UserSessions.AsNoTracking().Where(row => row.CreatedAt >= since)
            .Select(row => new { row.CreatedAt, row.UserId }).ToListAsync(cancellation);
        var failures = await db.AuditEvents.AsNoTracking()
            .Where(row => row.Kind == AuditKind.SignInFailed && row.At >= since).Select(row => row.At).ToListAsync(cancellation);
        var signInsOn = signIns.ToLookup(row => DayOf(row.CreatedAt), row => row.UserId);
        var failuresOn = failures.CountBy(DayOf).ToDictionary();
        var series = Enumerable.Range(0, range).Select(index => first.AddDays(index)).Select(day => new Day(
            day, signInsOn[day].Count(), signInsOn[day].Distinct().Count(), failuresOn.GetValueOrDefault(day),
            // Accounts older than the joining date have none, and were there all along.
            created.Count(at => at is null || DayOf(at.Value) <= day)));

        // Reports in the last 24 hours.
        var yesterday = now.AddHours(-24);
        var runs = await db.ReportEvents.AsNoTracking()
            .Where(row => row.At >= yesterday && (row.Kind == "run-completed" || row.Kind == "run-failed"))
            .GroupBy(row => row.Kind).Select(group => new { group.Key, Count = group.Count() })
            .ToDictionaryAsync(row => row.Key, row => row.Count, cancellation);
        var events = await db.AuditEvents.AsNoTracking().OrderByDescending(row => row.Id).Take(EventsShown).ToArrayAsync(cancellation);
        var reading = monitor.Last;
        return Results.Ok(new
        {
            now, days = range,
            // Before this, nobody's sign-in was recorded; the page says so while it falls inside the chart.
            recordedSince = await db.UserSessions.OrderBy(row => row.CreatedAt).Select(row => (DateTimeOffset?)row.CreatedAt)
                .FirstOrDefaultAsync(cancellation),
            people = new
            {
                total = accounts.Count,
                active = enabled.Count(row => Recently(row.Id)),
                inactive = enabled.Count(row => !Recently(row.Id)),
                added = created.Count(at => at >= since),
                signedIn = open.Select(row => row.UserId).Distinct().Count(),
                usingNow = open.Where(row => now - sessions.Times(row).Active < HubSessions.IdleAfter).Select(row => row.UserId).Distinct().Count(),
                deactivated = accounts.Count - enabled.Length,
                invited = enabled.Count(row => row.Invited),
                suspended = profiles.Values.Count(row => row.SuspendedUntil > now),
                restricted = profiles.Values.Count(row => row.Restricted),
            },
            series,
            alerts = await db.Alerts.CountAsync(row => row.ReviewedAt == null, cancellation),
            health = new
            {
                checkedAt = reading?.At,
                startedAt = monitor.StartedAt,
                version = SystemMonitor.Release.Version, builtAt = SystemMonitor.Release.BuiltAt,
                database = new { ok = reading?.Database ?? true, milliseconds = reading?.DatabaseMilliseconds },
                reports = new { ok = catalog.Ready, count = catalog.Entries.Length, scannedAt = catalog.ScannedAt, starting = catalog.Reading },
                runs = new { completed = runs.GetValueOrDefault("run-completed"), failed = runs.GetValueOrDefault("run-failed") },
            },
            events = events.Select(SessionEndpoints.Event),
        });
    }

    // ── Security ─────────────────────────────────────────────────────────────

    private sealed record AlertView(long Id, string Kind, string Subject, string? SubjectName, string? Detail,
        DateTimeOffset FirstAt, DateTimeOffset LastAt, int Count, DateTimeOffset? ReviewedAt, string? ReviewedByName);
    private static AlertView View(HubAlert row) => new(row.Id, row.Kind, row.Subject, row.SubjectName, row.Detail,
        row.FirstAt, row.LastAt, row.Count, row.ReviewedAt, row.ReviewedByName);

    /// <summary>What the bell shows: how many alerts are waiting, and the newest of them.</summary>
    private static async Task<IResult> AlertsAsync(HubIdentityDb db, CancellationToken cancellation) => Results.Ok(new
    {
        waiting = await db.Alerts.CountAsync(row => row.ReviewedAt == null, cancellation),
        alerts = (await WaitingAsync(db, cancellation)).Select(View),
    });

    private static Task<HubAlert[]> WaitingAsync(HubIdentityDb db, CancellationToken cancellation) =>
        db.Alerts.AsNoTracking().Where(row => row.ReviewedAt == null).OrderByDescending(row => row.LastAt)
            .Take(MaxAlerts).ToArrayAsync(cancellation);

    private static async Task<IResult> SecurityAsync(HubIdentityDb db, HubSessions sessions, CancellationToken cancellation)
    {
        var now = sessions.Now;
        var since = now - SecurityPeriod;
        var yesterday = now.AddHours(-24);
        var failed = db.AuditEvents.AsNoTracking().Where(row => row.Kind == AuditKind.SignInFailed && row.At >= since);
        var addresses = await failed.Where(row => row.IpAddress != null).GroupBy(row => row.IpAddress!)
            .Select(group => new { Address = group.Key, Count = group.Count(), LastAt = group.Max(row => row.At) })
            .OrderByDescending(row => row.Count).Take(5).ToArrayAsync(cancellation);

        // Accounts nobody can sign in to just now, and why. Deactivated ones are ordinary, not a security matter.
        var clock = DateTimeOffset.UtcNow;
        var locked = await db.Users.AsNoTracking()
            .Where(row => row.LockoutEnd > clock && row.LockoutEnd != EmployeeAdministration.DisabledUntil)
            .Select(row => new { row.Id, row.LockoutEnd }).ToArrayAsync(cancellation);
        var held = await db.UserProfiles.AsNoTracking().Where(row => row.SuspendedUntil > now || row.Restricted)
            .Select(row => new { row.UserId, row.SuspendedUntil, row.SuspendedReason, row.Restricted, row.RestrictedReason })
            .ToArrayAsync(cancellation);

        // Unusual: open from several addresses at once, or an administrator somewhere new.
        var open = await db.UserSessions.AsNoTracking().Where(row => row.EndedAt == null && row.ExpiresAt > now).ToArrayAsync(cancellation);
        var roles = await HubRole.AllAsync(db, cancellation);
        var unusual = new List<object>();
        var unusualPeople = new List<string>();
        foreach (var group in open.GroupBy(row => row.UserId))
        {
            var places = group.Select(row => row.IpAddress).Where(address => address is not null).Distinct().Count();
            foreach (var session in group.OrderByDescending(row => row.CreatedAt))
            {
                var place = roles.GetValueOrDefault(group.Key) == HubRole.AdministratorKey
                    ? await HubAlerts.NewPlaceAsync(db, session) : null;
                if (place is null && places < HubAlerts.ManyAddresses) continue;
                unusual.Add(new
                {
                    session.Id, session.UserId, session.CreatedAt, lastActiveAt = sessions.Times(session).Active,
                    session.IpAddress, session.Browser, session.Platform, session.Device,
                    addresses = places >= HubAlerts.ManyAddresses ? places : (int?)null, newPlace = place?.Split(':')[0],
                });
                unusualPeople.Add(group.Key);
            }
        }

        var people = unusualPeople.Concat(locked.Select(row => row.Id)).Concat(held.Select(row => row.UserId)).Distinct().ToArray();
        var reviewed = await db.Alerts.AsNoTracking().Where(row => row.ReviewedAt != null)
            .OrderByDescending(row => row.ReviewedAt).Take(ReviewedShown).ToArrayAsync(cancellation);
        return Results.Ok(new
        {
            now,
            waiting = await db.Alerts.CountAsync(row => row.ReviewedAt == null, cancellation),
            alerts = (await WaitingAsync(db, cancellation)).Select(View), reviewed = reviewed.Select(View),
            failures = new
            {
                day = await failed.CountAsync(row => row.At >= yesterday, cancellation),
                week = await failed.CountAsync(cancellation),
                addresses,
                latest = (await failed.OrderByDescending(row => row.Id).Take(FailuresShown).ToArrayAsync(cancellation))
                    .Select(row => new { row.Id, row.At, userId = row.TargetId, name = row.TargetName, row.Detail, row.IpAddress }),
            },
            people = await SessionEndpoints.PeopleAsync(db, people, cancellation),
            locked = locked.Select(row => new { userId = row.Id, until = row.LockoutEnd }),
            suspended = held.Where(row => row.SuspendedUntil > now)
                .Select(row => new { row.UserId, until = row.SuspendedUntil, reason = row.SuspendedReason }),
            restricted = held.Where(row => row.Restricted).Select(row => new { row.UserId, reason = row.RestrictedReason }),
            unusual,
        });
    }

    /// <summary>Marks an alert as dealt with. If the same thing happens again, that is a new alert.</summary>
    private static async Task<IResult> ReviewAsync(long id, HttpContext context, IAntiforgery antiforgery, HubIdentityDb db,
        HubSessions sessions, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var alert = await db.Alerts.FirstOrDefaultAsync(row => row.Id == id, cancellation);
        if (alert is null) return Results.NotFound();
        if (alert.ReviewedAt is null)
        {
            alert.ReviewedAt = sessions.Now;
            alert.ReviewedBy = context.User.FindFirstValue(ClaimTypes.NameIdentifier);
            alert.ReviewedByName = alert.ReviewedBy is { } by ? await HubAudit.NameAsync(db, by) : null;
            // The kind goes in as it is; the app words it.
            await db.AuditAsync(context, AuditKind.AlertReviewed, new AuditTarget("alert", id.ToString(), alert.SubjectName), alert.Kind);
            await db.SaveChangesAsync(cancellation);
        }
        return Results.Ok(View(alert));
    }
}
