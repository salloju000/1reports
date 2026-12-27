using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// The one role each person has. User is the absence of the other three. The names are Identity's role names; the
/// keys are what the API and the app use.
/// </summary>
internal static class HubRole
{
    internal const string Administrator = ReportAccess.AdministratorRole;
    internal const string UserManager = "User manager";
    internal const string Auditor = "Auditor";
    internal const string UserKey = "user", AdministratorKey = "administrator";

    /// <summary>The administration roles, the most powerful first.</summary>
    internal static readonly (string Key, string Name)[] Administration =
        [(AdministratorKey, Administrator), ("user-manager", UserManager), ("auditor", Auditor)];

    internal static bool IsKey(string? key) => key == UserKey || Administration.Any(role => role.Key == key);

    /// <summary>What a person reads: "User manager".</summary>
    internal static string Name(string key) => Administration.FirstOrDefault(role => role.Key == key).Name ?? "User";

    /// <summary>The key for someone's Identity roles. Other names among them (report roles) don't matter here.</summary>
    internal static string KeyOf(IEnumerable<string> names)
    {
        var held = names.ToHashSet(StringComparer.OrdinalIgnoreCase);
        return Administration.FirstOrDefault(role => held.Contains(role.Name)).Key ?? UserKey;
    }

    /// <summary>The role of everyone who has one of the administration roles, by user id. Everyone else is a User.</summary>
    internal static async Task<Dictionary<string, string>> AllAsync(HubIdentityDb db, CancellationToken cancellation)
    {
        var names = Administration.Select(role => role.Name).ToArray();
        var rows = await (
            from held in db.UserRoles
            join role in db.Roles on held.RoleId equals role.Id
            where names.Contains(role.Name)
            select new { held.UserId, role.Name }).ToListAsync(cancellation);
        return rows.GroupBy(row => row.UserId).ToDictionary(group => group.Key, group => KeyOf(group.Select(row => row.Name!)));
    }
}

/// <summary>
/// What the administration area lets someone do. Every administration endpoint names one of these policies, so who
/// may do what is decided here and nowhere else.
/// </summary>
internal static class AdminAccess
{
    /// <summary>See people, departments, report access, sessions, the audit log, the dashboard and security.</summary>
    internal const string View = "admin-view";
    /// <summary>Change people and departments, and end sessions. Accounts with an administration role need more: see <see cref="MayManage"/>.</summary>
    internal const string ManagePeople = "admin-people";
    /// <summary>Everything else: roles, report setup, report access, alerts and the organisation's details.</summary>
    internal const string Administer = "admin-all";

    private static readonly (string Policy, string Permission, string[] Roles)[] Rules =
    [
        (View, "view", [HubRole.Administrator, HubRole.UserManager, HubRole.Auditor]),
        (ManagePeople, "people", [HubRole.Administrator, HubRole.UserManager]),
        (Administer, "administer", [HubRole.Administrator]),
    ];

    internal static AuthorizationBuilder AddAdminPolicies(this AuthorizationBuilder builder)
    {
        foreach (var (policy, _, roles) in Rules)
            builder.AddPolicy(policy, rule => rule.RequireRole(roles).RequireClaim(ClaimTypes.NameIdentifier));
        return builder;
    }

    /// <summary>
    /// What someone with this role may do, for the app to leave out what they can't use. It is only a description:
    /// the policies above decide.
    /// </summary>
    internal static string[] Permissions(string roleKey) =>
        Rules.Where(rule => rule.Roles.Contains(HubRole.Name(roleKey))).Select(rule => rule.Permission).ToArray();

    /// <summary>
    /// Whether the person making this request may change an account with this role. A User manager looks after Users;
    /// an account that can itself administer is changed by Administrators only, so nobody can raise their own rights
    /// or take over a more powerful account.
    /// </summary>
    internal static bool MayManage(HttpContext context, string roleKey) =>
        roleKey == HubRole.UserKey || ReportAccess.IsAdministrator(context);

    internal static IResult AdministratorOnly() => Results.Problem(
        "Only an Administrator can change accounts that have an administration role, or give someone one.",
        statusCode: StatusCodes.Status403Forbidden,
        extensions: new Dictionary<string, object?> { ["code"] = "administrator-only" });
}
