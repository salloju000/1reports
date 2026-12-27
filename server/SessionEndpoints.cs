using System.Security.Claims;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// For the administration roles: who is signed in and on what, ending sessions, a person's sign-in history, and the audit log.
/// The answers carry a session's id only so that it can be named when ending it; a cookie, token or security stamp
/// is never part of them.
/// </summary>
internal static class SessionEndpoints
{
    internal const int PageSize = 50;
    /// <summary>How long an ended session stays on the Sessions page.</summary>
    private static readonly TimeSpan Recent = TimeSpan.FromHours(24);
    private static readonly TimeSpan History = TimeSpan.FromDays(90);
    private const int MaxHistory = 200;

    internal static void MapSessionAdministration(this WebApplication app)
    {
        var view = app.MapGroup("/api/admin").RequireAuthorization(AdminAccess.View);
        view.MapGet("/sessions", ListAsync);
        view.MapGet("/users/{id}/history", HistoryAsync);
        view.MapGet("/audit", AuditAsync);
        var manage = app.MapGroup("/api/admin").RequireAuthorization(AdminAccess.ManagePeople);
        manage.MapPost("/sessions/{id:guid}/end", EndAsync);
        manage.MapPost("/users/{id}/sessions/end", EndAllAsync);
    }

    private sealed record SessionView(Guid Id, string UserId, string Status, DateTimeOffset CreatedAt,
        DateTimeOffset LastActiveAt, DateTimeOffset ExpiresAt, DateTimeOffset? EndedAt, string? EndReason, string? EndedBy,
        string? IpAddress, string? Browser, string? Platform, string? Device, bool Current);
    internal sealed record PersonView(string Id, string FullName, string Email, string UserName, bool Administrator,
        bool Active, string? Department, string Role);

    /// <summary>active or idle while it is open; then expired when its time ran out, or ended when someone closed it.</summary>
    internal static string Status(HubUserSession row, DateTimeOffset active, DateTimeOffset now) =>
        row.EndedAt is not null ? "ended" : row.ExpiresAt <= now ? "expired"
        : now - active >= HubSessions.IdleAfter ? "idle" : "active";

    private static SessionView View(HubUserSession row, HubSessions sessions, Guid? current, IReadOnlyDictionary<string, string?> names)
    {
        var active = sessions.Times(row).Active;
        return new(row.Id, row.UserId, Status(row, active, sessions.Now), row.CreatedAt, active, row.ExpiresAt,
            // A session that ran out ended when it expired.
            row.EndedAt ?? (row.ExpiresAt <= sessions.Now ? row.ExpiresAt : null), row.EndReason,
            row.EndedBy is { } by && by != row.UserId ? names.GetValueOrDefault(by) : null,
            row.IpAddress, row.Browser, row.Platform, row.Device, row.Id == current);
    }

    /// <summary>The names of whoever ended these sessions.</summary>
    private static async Task<Dictionary<string, string?>> EndedByAsync(HubIdentityDb db, IEnumerable<HubUserSession> rows)
    {
        var names = new Dictionary<string, string?>();
        foreach (var id in rows.Where(row => row.EndedBy is not null && row.EndedBy != row.UserId).Select(row => row.EndedBy!).Distinct())
            names[id] = await HubAudit.NameAsync(db, id);
        return names;
    }

    internal static async Task<PersonView[]> PeopleAsync(HubIdentityDb db, string[] ids, CancellationToken cancellation)
    {
        var roles = await HubRole.AllAsync(db, cancellation);
        var accounts = await db.Users.AsNoTracking().Where(row => ids.Contains(row.Id)).ToArrayAsync(cancellation);
        var profiles = await db.UserProfiles.AsNoTracking().Where(row => ids.Contains(row.UserId))
            .ToDictionaryAsync(row => row.UserId, cancellation);
        var departments = await db.Departments.AsNoTracking().ToDictionaryAsync(row => row.Id, row => row.Name, cancellation);
        return accounts.Select(account =>
        {
            var profile = profiles.GetValueOrDefault(account.Id);
            var role = roles.GetValueOrDefault(account.Id, HubRole.UserKey);
            return new PersonView(account.Id, profile?.FullName ?? "", account.Email ?? "", account.UserName ?? "",
                role == HubRole.AdministratorKey, account.LockoutEnd != EmployeeAdministration.DisabledUntil,
                profile?.DepartmentId is { } id ? departments.GetValueOrDefault(id) : null, role);
        }).ToArray();
    }

    private static async Task<IResult> ListAsync(HttpContext context, HubIdentityDb db, HubSessions sessions,
        CancellationToken cancellation)
    {
        var now = sessions.Now;
        var since = now - Recent;
        var rows = await db.UserSessions.AsNoTracking()
            .Where(row => row.ExpiresAt > since && (row.EndedAt == null || row.EndedAt > since))
            .OrderByDescending(row => row.CreatedAt).ToArrayAsync(cancellation);
        var names = await EndedByAsync(db, rows);
        var current = HubSessions.Current(context);
        return Results.Ok(new
        {
            now, idleMinutes = (int)HubSessions.IdleAfter.TotalMinutes,
            people = await PeopleAsync(db, rows.Select(row => row.UserId).Distinct().ToArray(), cancellation),
            sessions = rows.Select(row => View(row, sessions, current, names)),
        });
    }

    private static async Task<IResult> HistoryAsync(string id, HttpContext context, HubIdentityDb db, HubSessions sessions,
        CancellationToken cancellation)
    {
        var person = (await PeopleAsync(db, [id], cancellation)).FirstOrDefault();
        if (person is null) return Results.NotFound();
        var since = sessions.Now - History;
        var rows = await db.UserSessions.AsNoTracking().Where(row => row.UserId == id && row.CreatedAt > since)
            .OrderByDescending(row => row.CreatedAt).Take(MaxHistory).ToArrayAsync(cancellation);
        var failures = await db.AuditEvents.AsNoTracking()
            .Where(row => row.TargetId == id && row.Kind == AuditKind.SignInFailed && row.At > since)
            .OrderByDescending(row => row.At).Take(MaxHistory)
            .Select(row => new { row.Id, row.At, row.Detail, row.IpAddress }).ToArrayAsync(cancellation);
        var names = await EndedByAsync(db, rows);
        var current = HubSessions.Current(context);
        return Results.Ok(new
        {
            now = sessions.Now, person, sessions = rows.Select(row => View(row, sessions, current, names)), failures,
        });
    }

    /// <summary>Ends one session. It is refused from its next request on.</summary>
    private static async Task<IResult> EndAsync(Guid id, HttpContext context, IAntiforgery antiforgery, HubIdentityDb db,
        HubSessions sessions, UserManager<IdentityUser> users, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        if (id == HubSessions.Current(context))
            return Results.Problem("This is the session you are using. Use Sign out instead.", statusCode: 409,
                extensions: new Dictionary<string, object?> { ["code"] = "current-session" });
        var row = await db.UserSessions.FirstOrDefaultAsync(item => item.Id == id, cancellation);
        if (row is null) return Results.NotFound();
        if (!await MayEndAsync(context, users, row.UserId)) return AdminAccess.AdministratorOnly();
        // Already over: what was asked for is true, and there is nothing new to record.
        if (row.EndedAt is not null || row.ExpiresAt <= sessions.Now) return Results.NoContent();
        sessions.End(row, SessionEnd.Administrator, context.User.FindFirstValue(ClaimTypes.NameIdentifier));
        await db.AuditAsync(context, AuditKind.SessionEnded, HubAudit.Person(row.UserId, await HubAudit.NameAsync(db, row.UserId)),
            new DeviceInfo(row.Browser, row.Platform, row.Device).Summary);
        await db.SaveChangesAsync(cancellation);
        sessions.Refuse(row);
        return Results.NoContent();
    }

    /// <summary>Anyone who may end sessions may end their own; those of an account with an administration role, only an Administrator.</summary>
    private static async Task<bool> MayEndAsync(HttpContext context, UserManager<IdentityUser> users, string userId) =>
        userId == context.User.FindFirstValue(ClaimTypes.NameIdentifier)
        || await users.FindByIdAsync(userId) is { } account
            && AdminAccess.MayManage(context, HubRole.KeyOf(await users.GetRolesAsync(account)));

    /// <summary>
    /// Ends every session a person has. For someone else, their security stamp changes too, which also refuses a
    /// sign-in that was completing at that very moment. An administrator doing this to themselves keeps the session
    /// they are using.
    /// </summary>
    private static async Task<IResult> EndAllAsync(string id, HttpContext context, IAntiforgery antiforgery, HubIdentityDb db,
        HubSessions sessions, UserManager<IdentityUser> users, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var account = await users.FindByIdAsync(id);
        if (account is null) return Results.NotFound();
        if (!await MayEndAsync(context, users, id)) return AdminAccess.AdministratorOnly();
        var actor = context.User.FindFirstValue(ClaimTypes.NameIdentifier);
        await using var transaction = await db.Database.BeginTransactionAsync(cancellation);
        var ended = await sessions.EndAllAsync(db, id, SessionEnd.Administrator, actor, cancellation,
            except: HubSessions.Current(context));
        if (ended.Length > 0)
            await db.AuditAsync(context, AuditKind.SessionsEnded, HubAudit.Person(id, await HubAudit.NameAsync(db, id)),
                ended.Length == 1 ? "1 session" : $"{ended.Length} sessions");
        await db.SaveChangesAsync(cancellation);
        // An invitation that hasn't been accepted depends on the stamp, so it is left alone.
        if (id != actor && await users.HasPasswordAsync(account))
        {
            var updated = await users.UpdateSecurityStampAsync(account);
            if (!updated.Succeeded) throw new InvalidOperationException("The security stamp could not be changed.");
        }
        await transaction.CommitAsync(cancellation);
        sessions.Refuse(ended);
        return Results.Ok(new { ended = ended.Length });
    }

    /// <summary>
    /// The audit log, newest first, <see cref="PageSize"/> events at a time. <paramref name="before"/> is the id of the
    /// last event already shown, so events added meanwhile don't shift the pages.
    /// </summary>
    private static async Task<IResult> AuditAsync(HubIdentityDb db, string? group, string? person, string? search,
        DateTimeOffset? from, DateTimeOffset? to, long? before, CancellationToken cancellation)
    {
        var rows = db.AuditEvents.AsNoTracking().AsQueryable();
        if (group is { Length: > 0 })
        {
            if (!AuditKind.Groups.TryGetValue(group, out var kinds))
                return Results.ValidationProblem(new Dictionary<string, string[]> { ["group"] = ["Unknown kind of event."] });
            rows = rows.Where(row => kinds.Contains(row.Kind));
        }
        if (person is { Length: > 0 }) rows = rows.Where(row => row.ActorId == person || row.TargetId == person);
        if (search?.Trim() is { Length: > 0 } text)
        {
            if (text.Length > 100) text = text[..100];
            rows = rows.Where(row => row.ActorName!.Contains(text) || row.TargetName!.Contains(text)
                || row.Detail!.Contains(text) || row.IpAddress!.Contains(text));
        }
        if (from is { } first) rows = rows.Where(row => row.At >= first);
        if (to is { } last) rows = rows.Where(row => row.At < last);
        // The total is of everything that matches, not only what is left to show.
        var total = await rows.CountAsync(cancellation);
        if (before is { } id) rows = rows.Where(row => row.Id < id);
        var page = await rows.OrderByDescending(row => row.Id).Take(PageSize + 1).ToArrayAsync(cancellation);
        return Results.Ok(new
        {
            total, more = page.Length > PageSize,
            events = page.Take(PageSize).Select(Event),
        });
    }

    /// <summary>An audit event as the app reads it.</summary>
    internal static object Event(HubAuditEvent row) => new
    {
        row.Id, row.At, row.Kind, row.ActorId, row.ActorName, row.TargetType, row.TargetId, row.TargetName, row.Detail, row.IpAddress,
    };
}
