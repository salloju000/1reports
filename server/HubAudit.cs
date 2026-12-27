using System.Security.Claims;
using Microsoft.EntityFrameworkCore;

/// <summary>The kinds of event the audit log records, by the group the log can be narrowed to.</summary>
internal static class AuditKind
{
    internal const string SignedIn = "signed-in", SignInFailed = "sign-in-failed", SignedOut = "signed-out",
        PasswordChanged = "password-changed", InvitationAccepted = "invitation-accepted";
    internal const string SessionEnded = "session-ended", SessionsEnded = "sessions-ended";
    internal const string UserCreated = "user-created", UserUpdated = "user-updated", RoleChanged = "role-changed",
        UserActivated = "user-activated", UserDeactivated = "user-deactivated", InvitationCreated = "invitation-created",
        UserSuspended = "user-suspended", SuspensionEnded = "suspension-ended", UserRestricted = "user-restricted",
        RestrictionRemoved = "restriction-removed", UserUnlocked = "user-unlocked",
        DepartmentCreated = "department-created", DepartmentUpdated = "department-updated", DepartmentDeleted = "department-deleted";
    internal const string ReportAssigned = "report-assigned", ReportUnassigned = "report-unassigned", ReportMoved = "report-moved",
        ReportRenamed = "report-renamed", ReportPublished = "report-published",
        ParametersShared = "parameters-shared", ParametersUnshared = "parameters-unshared",
        DatabaseLoginSaved = "database-login-saved", DatabaseLoginRemoved = "database-login-removed";
    internal const string OrganizationUpdated = "organization-updated";
    internal const string AlertReviewed = "alert-reviewed";

    internal static readonly IReadOnlyDictionary<string, string[]> Groups = new Dictionary<string, string[]>
    {
        ["sign-in"] = [SignedIn, SignInFailed, SignedOut, PasswordChanged, InvitationAccepted],
        ["sessions"] = [SessionEnded, SessionsEnded],
        ["people"] = [UserCreated, UserUpdated, RoleChanged, UserActivated, UserDeactivated, InvitationCreated,
            UserSuspended, SuspensionEnded, UserRestricted, RestrictionRemoved, UserUnlocked,
            DepartmentCreated, DepartmentUpdated, DepartmentDeleted],
        ["reports"] = [ReportAssigned, ReportUnassigned, ReportMoved, ReportRenamed, ReportPublished,
            ParametersShared, ParametersUnshared, DatabaseLoginSaved, DatabaseLoginRemoved],
        ["organization"] = [OrganizationUpdated],
        ["security"] = [AlertReviewed],
    };
}

/// <summary>What an audit event was about. The name is what the log shows later, even if the thing is gone.</summary>
internal sealed record AuditTarget(string Type, string? Id, string? Name);

/// <summary>
/// Writes the audit log. An event is added to the database context that makes the change and saved with it, so a
/// change is never kept without its record. Events hold names and what changed, never a password, a token or anything
/// a person typed into a password field.
/// </summary>
internal static class HubAudit
{
    /// <summary>
    /// Adds an event by the person making this request (or by <paramref name="actor"/>, when they are only just
    /// signing in). The caller saves it.
    /// </summary>
    internal static async Task AuditAsync(this HubIdentityDb db, HttpContext context, string kind, AuditTarget? target = null,
        string? detail = null, string? actor = null, Guid? session = null, bool anonymous = false)
    {
        var id = anonymous ? null : actor ?? context.User.FindFirstValue(ClaimTypes.NameIdentifier);
        db.AuditEvents.Add(new HubAuditEvent
        {
            At = context.RequestServices.GetRequiredService<TimeProvider>().GetUtcNow(),
            Kind = kind,
            ActorId = id,
            ActorName = id is null ? null : Fit(await NameAsync(db, id), HubAuditEvent.MaxName),
            TargetType = target?.Type,
            TargetId = target?.Id,
            TargetName = Fit(target?.Name, HubAuditEvent.MaxName),
            Detail = Fit(detail, HubAuditEvent.MaxDetail),
            IpAddress = HubSessions.Address(context),
            SessionId = session ?? HubSessions.Current(context),
        });
    }

    /// <summary>A person's full name, else their email address.</summary>
    internal static async Task<string?> NameAsync(HubIdentityDb db, string userId)
    {
        var name = await db.UserProfiles.Where(row => row.UserId == userId).Select(row => row.FullName).FirstOrDefaultAsync();
        return !string.IsNullOrEmpty(name) ? name
            : await db.Users.Where(row => row.Id == userId).Select(row => row.Email).FirstOrDefaultAsync();
    }

    internal static AuditTarget Person(string id, string? name) => new("user", id, name);
    internal static AuditTarget Department(Guid id, string name) => new("department", id.ToString(), name);
    internal static AuditTarget Report(string id, string name) => new("report", id, name);

    /// <summary>"Email: a@x → b@x; Department: Printing → Lamination", leaving out what stayed the same.</summary>
    internal static string? Changes(params (string Field, string? Before, string? After)[] fields)
    {
        var changed = fields.Where(field => !string.Equals(field.Before ?? "", field.After ?? "", StringComparison.Ordinal))
            .Select(field => $"{field.Field}: {Shown(field.Before)} → {Shown(field.After)}").ToArray();
        return changed.Length == 0 ? null : string.Join("; ", changed);
    }

    private static string Shown(string? value) => string.IsNullOrEmpty(value) ? "none" : value;

    internal static string? Fit(string? text, int length) => text is null || text.Length <= length ? text : text[..(length - 1)] + "…";
}
