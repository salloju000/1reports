using System.Security.Claims;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// Who may open a report. The other administration roles make no difference here:
/// <list type="bullet">
/// <item>Administrators may open every published report (they manage them).</item>
/// <item>Everyone else may open only the reports in their department's collection, assigned on the
/// Report access page. Someone without a department, or in a department with no reports, sees none.</item>
/// </list>
/// Every report endpoint (list, workspace, detail, view, render, favorites) asks here, so a report that is
/// not assigned cannot be reached by a direct URL or API call either: it answers 404, as if it did not exist.
/// </summary>
internal static class ReportAccess
{
    internal const string AdministratorRole = "Administrator";
    /// <summary>They may open the report, but the catalog doesn't have it: removed, or not read yet.</summary>
    internal const string Missing = "report-missing";

    internal static bool IsAdministrator(HttpContext context) => context.User.IsInRole(AdministratorRole);

    internal static async Task<CrystalEntry[]> VisibleAsync(HttpContext context, ICrystalReportCatalog catalog,
        HubIdentityDb db, CancellationToken cancellation)
    {
        if (IsAdministrator(context)) return catalog.Entries;
        var assigned = await AssignedAsync(context.User.FindFirstValue(ClaimTypes.NameIdentifier), db, cancellation);
        return assigned.Count == 0 ? [] : catalog.Entries.Where(entry => assigned.Contains(entry.Id)).ToArray();
    }

    internal static async Task<CrystalEntry?> FindAsync(string id, HttpContext context, ICrystalReportCatalog catalog,
        HubIdentityDb db, CancellationToken cancellation)
    {
        var entry = catalog.Entries.FirstOrDefault(row => row.Id == id);
        if (entry is null || IsAdministrator(context)) return entry;
        return (await AssignedAsync(context.User.FindFirstValue(ClaimTypes.NameIdentifier), db, cancellation)).Contains(entry.Id) ? entry : null;
    }

    /// <summary>
    /// The same rules for a report made while its owner is away (see <see cref="ScheduleRunner"/>), read from the
    /// database because there is no signed-in request: the report if they may run it now, otherwise why not.
    /// </summary>
    internal static async Task<(CrystalEntry? Entry, string? Refused)> FindForAsync(string user, string id, ICrystalReportCatalog catalog,
        HubIdentityDb db, DateTimeOffset now, CancellationToken cancellation)
    {
        var inactive = await db.Users.Where(row => row.Id == user).Select(row => (bool?)(row.LockoutEnd == EmployeeAdministration.DisabledUntil))
            .FirstOrDefaultAsync(cancellation);
        var profile = await db.UserProfiles.AsNoTracking().FirstOrDefaultAsync(row => row.UserId == user, cancellation);
        if (inactive != false || profile?.IsSuspended(now) == true) return (null, "no-access");
        if (profile?.Restricted == true) return (null, "account-restricted");
        var administrator = await db.UserRoles.AnyAsync(row => row.UserId == user
            && db.Roles.Any(role => role.Id == row.RoleId && role.Name == AdministratorRole), cancellation);
        if (!administrator && !(await AssignedAsync(user, db, cancellation)).Contains(id)) return (null, "no-access");
        var entry = catalog.Entries.FirstOrDefault(row => row.Id == id);
        return entry is null ? (null, Missing) : (entry, null);
    }

    /// <summary>Whether the person may run the reports they can open: an administrator can pause that for an account.</summary>
    internal static async Task<bool> MayRunAsync(HttpContext context, HubIdentityDb db, CancellationToken cancellation)
    {
        var user = context.User.FindFirstValue(ClaimTypes.NameIdentifier);
        return !await db.UserProfiles.AnyAsync(row => row.UserId == user && row.Restricted, cancellation);
    }

    /// <summary>The report ids in this person's department collection.</summary>
    private static async Task<HashSet<string>> AssignedAsync(string? user, HubIdentityDb db, CancellationToken cancellation)
    {
        if (user is null) return [];
        var ids = await (
            from profile in db.UserProfiles
            where profile.UserId == user && profile.DepartmentId != null
            join assignment in db.DepartmentReports on profile.DepartmentId equals assignment.DepartmentId
            select assignment.ReportId).ToListAsync(cancellation);
        return ids.ToHashSet(StringComparer.Ordinal);
    }
}
