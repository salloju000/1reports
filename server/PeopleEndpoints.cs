using System.Net.Mail;
using System.Security.Claims;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// The directory administrators and user managers look after: departments, and the people who sign in to 1Reports.
/// Accounts are Identity users; the full name and department live in <see cref="HubUserProfile"/>.
/// A person gets access either with a password the administrator sets, or with a one-time
/// invitation link they open to choose their own password.
/// </summary>
internal static partial class PeopleEndpoints
{
    internal const string InvitationPurpose = "HubInvitation";

    internal static void MapPeopleAdministration(this WebApplication app)
    {
        var admin = app.MapGroup("/api/admin")
            .RequireAuthorization(AdminAccess.View);
        admin.MapGet("/departments", ListDepartmentsAsync);
        admin.MapGet("/users", ListUsersAsync);
        var manage = app.MapGroup("/api/admin").RequireAuthorization(AdminAccess.ManagePeople);
        manage.MapPost("/departments", CreateDepartmentAsync);
        manage.MapPut("/departments/{id:guid}", UpdateDepartmentAsync);
        manage.MapDelete("/departments/{id:guid}", DeleteDepartmentAsync);
        manage.MapPost("/users", CreateUserAsync);
        manage.MapPut("/users/{id}", UpdateUserAsync);
        manage.MapPut("/users/{id}/status", SetStatusAsync);
        manage.MapPost("/users/{id}/invitation", ReissueInvitationAsync);
        manage.MapPut("/users/{id}/suspension", SuspendAsync);
        manage.MapPut("/users/{id}/restriction", RestrictAsync);
        manage.MapPost("/users/{id}/unlock", UnlockAsync);
        app.MapPost("/api/auth/invitation", AcceptInvitationAsync).AllowAnonymous().RequireRateLimiting("sign-in");
    }

    // ── Departments ──────────────────────────────────────────────────────────

    internal sealed record DepartmentRequest(string? Name, string? Description);
    private sealed record DepartmentView(Guid Id, string Name, string? Description, int Users, int Reports = 0);

    private static async Task<IResult> ListDepartmentsAsync(HubIdentityDb db, ICrystalReportCatalog catalog,
        CancellationToken cancellation)
    {
        var counts = await db.UserProfiles.Where(row => row.DepartmentId != null)
            .GroupBy(row => row.DepartmentId!.Value)
            .Select(group => new { group.Key, Count = group.Count() })
            .ToDictionaryAsync(row => row.Key, row => row.Count, cancellation);
        // Count only reports that are still published; assignments to retired reports are kept but not shown.
        var published = catalog.Entries.Select(entry => entry.Id).ToHashSet(StringComparer.Ordinal);
        var reports = (await db.DepartmentReports.AsNoTracking().ToListAsync(cancellation))
            .Where(row => published.Contains(row.ReportId))
            .GroupBy(row => row.DepartmentId).ToDictionary(group => group.Key, group => group.Count());
        var departments = await db.Departments.AsNoTracking().ToListAsync(cancellation);
        return Results.Ok(departments.OrderBy(row => row.Name, StringComparer.OrdinalIgnoreCase)
            .Select(row => new DepartmentView(row.Id, row.Name, row.Description, counts.GetValueOrDefault(row.Id),
                reports.GetValueOrDefault(row.Id))));
    }

    private static async Task<IResult> CreateDepartmentAsync(DepartmentRequest request, HttpContext context,
        IAntiforgery antiforgery, HubIdentityDb db, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var (name, description, errors) = ValidateDepartment(request);
        if (errors.Count == 0 && await NameTakenAsync(db, name, null, cancellation))
            errors["name"] = ["A department with this name already exists."];
        if (errors.Count > 0) return Results.ValidationProblem(errors);
        var department = new HubDepartment
        {
            Id = Guid.NewGuid(), Name = name, Description = description, CreatedAt = DateTimeOffset.UtcNow,
        };
        db.Departments.Add(department);
        await db.AuditAsync(context, AuditKind.DepartmentCreated, HubAudit.Department(department.Id, name));
        await db.SaveChangesAsync(cancellation);
        return Results.Created($"/api/admin/departments/{department.Id}",
            new DepartmentView(department.Id, department.Name, department.Description, 0));
    }

    private static async Task<IResult> UpdateDepartmentAsync(Guid id, DepartmentRequest request, HttpContext context,
        IAntiforgery antiforgery, HubIdentityDb db, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var department = await db.Departments.FindAsync([id], cancellation);
        if (department is null) return Results.NotFound();
        var (name, description, errors) = ValidateDepartment(request);
        if (errors.Count == 0 && await NameTakenAsync(db, name, id, cancellation))
            errors["name"] = ["A department with this name already exists."];
        if (errors.Count > 0) return Results.ValidationProblem(errors);
        var changes = HubAudit.Changes(("Name", department.Name, name), ("Description", department.Description, description));
        department.Name = name;
        department.Description = description;
        if (changes is not null)
            await db.AuditAsync(context, AuditKind.DepartmentUpdated, HubAudit.Department(id, name), changes);
        await db.SaveChangesAsync(cancellation);
        var users = await db.UserProfiles.CountAsync(row => row.DepartmentId == id, cancellation);
        var assigned = await db.DepartmentReports.CountAsync(row => row.DepartmentId == id, cancellation);
        return Results.Ok(new DepartmentView(department.Id, department.Name, department.Description, users, assigned));
    }

    private static async Task<IResult> DeleteDepartmentAsync(Guid id, HttpContext context, IAntiforgery antiforgery,
        HubIdentityDb db, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var department = await db.Departments.FindAsync([id], cancellation);
        if (department is null) return Results.NotFound();
        if (await db.UserProfiles.AnyAsync(row => row.DepartmentId == id, cancellation))
            return Problem(409, "department-in-use", "Move this department's people to another department first.");
        // Its report collection goes with it; the reports stay in the library and in other departments.
        db.Departments.Remove(department);
        await db.AuditAsync(context, AuditKind.DepartmentDeleted, HubAudit.Department(id, department.Name));
        await db.SaveChangesAsync(cancellation);
        return Results.NoContent();
    }

    internal static (string Name, string? Description, Dictionary<string, string[]> Errors) ValidateDepartment(
        DepartmentRequest request)
    {
        var errors = new Dictionary<string, string[]>();
        var name = Collapse(request.Name);
        var description = string.IsNullOrWhiteSpace(request.Description) ? null : request.Description.Trim();
        if (name.Length == 0) errors["name"] = ["Enter a department name."];
        else if (name.Length > HubDepartment.MaxName) errors["name"] = [$"Use at most {HubDepartment.MaxName} characters."];
        if (description?.Length > HubDepartment.MaxDescription)
            errors["description"] = [$"Use at most {HubDepartment.MaxDescription} characters."];
        return (name, description, errors);
    }

    private static Task<bool> NameTakenAsync(HubIdentityDb db, string name, Guid? except, CancellationToken cancellation)
    {
        var upper = name.ToUpperInvariant();
        return db.Departments.AnyAsync(row => row.Name.ToUpper() == upper && row.Id != except, cancellation);
    }

    // ── People ───────────────────────────────────────────────────────────────

    internal sealed record UserRequest(
        string? FullName, string? UserName, string? Email, Guid? DepartmentId,
        string? Access, string? Password, bool? Active, string? Role = null);
    private sealed record UserView(
        string Id, string FullName, string UserName, string Email, Guid? DepartmentId,
        bool Active, bool Administrator, bool InvitationPending, string Role,
        // Too many wrong passwords: sign-in is refused for a few minutes.
        bool Locked, DateTimeOffset? SuspendedUntil, string? SuspendedReason, bool Restricted, string? RestrictedReason,
        DateTimeOffset? CreatedAt, DateTimeOffset? LastUsedAt = null);
    private sealed record StatusRequest(bool? Active);
    private sealed record InvitationRequest(string? UserId, string? Token, string? Password);

    private static async Task<IResult> ListUsersAsync(HubIdentityDb db, HubSessions sessions, CancellationToken cancellation)
    {
        var profiles = await db.UserProfiles.AsNoTracking().ToDictionaryAsync(row => row.UserId, cancellation);
        var roles = await HubRole.AllAsync(db, cancellation);
        var accounts = await db.Users.AsNoTracking().ToListAsync(cancellation);
        var used = await LastUsedAsync(db, cancellation);
        return Results.Ok(accounts
            .Select(account => View(account, profiles.GetValueOrDefault(account.Id), roles.GetValueOrDefault(account.Id, HubRole.UserKey),
                sessions.Now, used.TryGetValue(account.Id, out var at) ? at : null))
            .OrderBy(view => string.IsNullOrEmpty(view.FullName) ? view.Email : view.FullName, StringComparer.OrdinalIgnoreCase));
    }

    /// <summary>
    /// When each person last signed in or worked with a report. Sign-ins have been recorded only since sessions were
    /// added; report activity goes back further, so it stands in for the older ones.
    /// </summary>
    internal static async Task<Dictionary<string, DateTimeOffset>> LastUsedAsync(HubIdentityDb db, CancellationToken cancellation)
    {
        var used = await db.UserSessions.GroupBy(row => row.UserId)
            .Select(group => new { group.Key, At = group.Max(row => row.CreatedAt) })
            .ToDictionaryAsync(row => row.Key, row => row.At, cancellation);
        foreach (var row in await db.ReportEvents.GroupBy(row => row.UserId)
            .Select(group => new { group.Key, At = group.Max(row => row.At) }).ToListAsync(cancellation))
            if (!used.TryGetValue(row.Key, out var at) || at < row.At) used[row.Key] = row.At;
        return used;
    }

    private static async Task<IResult> CreateUserAsync(UserRequest request, HttpContext context, IAntiforgery antiforgery,
        HubIdentityDb db, UserManager<IdentityUser> users, RoleManager<IdentityRole> roles, HubSessions sessions,
        HubAlerts alerts, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var input = ValidateUser(request, creating: true);
        var role = input.Role ?? HubRole.UserKey;
        if (!input.Errors.ContainsKey("role") && !AdminAccess.MayManage(context, role)) return AdminAccess.AdministratorOnly();
        var errors = input.Errors;
        if (errors.Count == 0) await CheckDirectoryAsync(input, null, db, users, errors, cancellation);
        if (errors.Count > 0) return Results.ValidationProblem(errors);

        var invite = input.Access == "invite";
        await using var transaction = await db.Database.BeginTransactionAsync(cancellation);
        var account = new IdentityUser
        {
            UserName = input.UserName, Email = input.Email, LockoutEnabled = true,
            // An administrator who sets the password vouches for the address; an invited person
            // confirms it by opening the link sent to them.
            EmailConfirmed = !invite,
        };
        var created = invite ? await users.CreateAsync(account) : await users.CreateAsync(account, input.Password!);
        if (!created.Succeeded) return Results.ValidationProblem(IdentityErrors(created));
        if (request.Active == false) await users.SetLockoutEndDateAsync(account, EmployeeAdministration.DisabledUntil);
        await GiveRoleAsync(account, role, users, roles);
        db.UserProfiles.Add(new HubUserProfile
        {
            UserId = account.Id, FullName = input.FullName, DepartmentId = input.DepartmentId, CreatedAt = sessions.Now,
        });
        await db.AuditAsync(context, AuditKind.UserCreated, HubAudit.Person(account.Id, input.FullName),
            $"{HubRole.Name(role)}; {await DepartmentNameAsync(db, input.DepartmentId, cancellation)}; "
            + (invite ? "invited by link" : "password set by the administrator") + (request.Active == false ? "; inactive" : ""));
        await db.SaveChangesAsync(cancellation);
        var token = invite ? await users.GenerateUserTokenAsync(account, TokenOptions.DefaultProvider, InvitationPurpose) : null;
        await transaction.CommitAsync(cancellation);
        await AlertRoleAsync(alerts, db, context, account.Id, input.FullName, role);

        var profile = await db.UserProfiles.AsNoTracking().FirstAsync(row => row.UserId == account.Id, cancellation);
        return Results.Created($"/api/admin/users/{account.Id}", new
        {
            user = View(account, profile, role, sessions.Now),
            invitation = token is null ? null : new { userId = account.Id, token },
        });
    }

    private static async Task<IResult> UpdateUserAsync(string id, UserRequest request, HttpContext context,
        IAntiforgery antiforgery, HubIdentityDb db, UserManager<IdentityUser> users, RoleManager<IdentityRole> roles,
        HubSessions sessions, HubAlerts alerts, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var account = await users.FindByIdAsync(id);
        if (account is null) return Results.NotFound();
        var oldRole = HubRole.KeyOf(await users.GetRolesAsync(account));
        if (!AdminAccess.MayManage(context, oldRole)) return AdminAccess.AdministratorOnly();
        var input = ValidateUser(request, creating: false);
        // Role is optional on update: leaving it out keeps the current one.
        var role = input.Role ?? oldRole;
        if (!input.Errors.ContainsKey("role") && !AdminAccess.MayManage(context, role)) return AdminAccess.AdministratorOnly();
        var errors = input.Errors;
        if (errors.Count == 0) await CheckDirectoryAsync(input, account.Id, db, users, errors, cancellation);
        if (errors.Count > 0) return Results.ValidationProblem(errors);
        if (oldRole == HubRole.AdministratorKey && role != oldRole)
        {
            if (account.Id == ActorId(context))
                return Problem(409, "self-demotion", "You can't remove your own administrator role.");
            if (!await AnotherActiveAdministratorAsync(account, users, db, sessions.Now, cancellation))
                return Problem(409, "last-administrator", "Keep at least one active administrator.");
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellation);
        var identityChanged = !string.Equals(account.UserName, input.UserName, StringComparison.Ordinal)
            || !string.Equals(account.Email, input.Email, StringComparison.Ordinal);
        var (oldUserName, oldEmail) = (account.UserName, account.Email);
        account.UserName = input.UserName;
        account.Email = input.Email;
        var updated = await users.UpdateAsync(account);
        if (!updated.Succeeded) return Results.ValidationProblem(IdentityErrors(updated));
        // A new sign-in name or address ends the person's existing sessions.
        if (identityChanged) await users.UpdateSecurityStampAsync(account);

        var profile = await db.UserProfiles.FindAsync([account.Id], cancellation);
        if (profile is null)
        {
            profile = new HubUserProfile { UserId = account.Id, FullName = input.FullName };
            db.UserProfiles.Add(profile);
        }
        var person = HubAudit.Person(account.Id, input.FullName);
        var changes = HubAudit.Changes(("Name", profile.FullName, input.FullName), ("Username", oldUserName, input.UserName),
            ("Email", oldEmail, input.Email), ("Department", await DepartmentNameAsync(db, profile.DepartmentId, cancellation),
                await DepartmentNameAsync(db, input.DepartmentId, cancellation)));
        if (changes is not null) await db.AuditAsync(context, AuditKind.UserUpdated, person, changes);
        profile.FullName = input.FullName;
        profile.DepartmentId = input.DepartmentId;
        if (role != oldRole)
        {
            await GiveRoleAsync(account, role, users, roles);
            Ensure(await users.UpdateSecurityStampAsync(account));
            await db.AuditAsync(context, AuditKind.RoleChanged, person,
                HubAudit.Changes(("Role", HubRole.Name(oldRole), HubRole.Name(role))));
        }
        // A new role, sign-in name or address needs a new sign-in. The administrator making the change to their own
        // account signs in again too: their cookie still describes the old one.
        var ended = identityChanged || role != oldRole
            ? await sessions.EndAllAsync(db, account.Id, SessionEnd.AccountChanged, ActorId(context), cancellation) : [];
        await db.SaveChangesAsync(cancellation);
        await transaction.CommitAsync(cancellation);
        sessions.Refuse(ended);
        if (role != oldRole) await AlertRoleAsync(alerts, db, context, account.Id, input.FullName, role);
        return Results.Ok(View(account, profile, role, sessions.Now));
    }

    private static async Task<IResult> SetStatusAsync(string id, StatusRequest request, HttpContext context,
        IAntiforgery antiforgery, HubIdentityDb db, UserManager<IdentityUser> users, HubSessions sessions,
        CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        if (request.Active is not bool active)
            return Results.ValidationProblem(new Dictionary<string, string[]> { ["active"] = ["Specify true or false."] });
        var account = await users.FindByIdAsync(id);
        if (account is null) return Results.NotFound();
        var role = HubRole.KeyOf(await users.GetRolesAsync(account));
        if (!AdminAccess.MayManage(context, role)) return AdminAccess.AdministratorOnly();
        if (!active)
        {
            if (account.Id == ActorId(context))
                return Problem(409, "self-deactivation", "You can't deactivate your own account.");
            if (role == HubRole.AdministratorKey
                && !await AnotherActiveAdministratorAsync(account, users, db, sessions.Now, cancellation))
                return Problem(409, "last-administrator", "Keep at least one active administrator.");
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellation);
        Ensure(await users.SetLockoutEnabledAsync(account, true));
        Ensure(await users.SetLockoutEndDateAsync(account, active ? null : EmployeeAdministration.DisabledUntil));
        if (active) Ensure(await users.ResetAccessFailedCountAsync(account));
        else Ensure(await users.UpdateSecurityStampAsync(account));
        // Deactivation signs the person out everywhere at once.
        var ended = active ? [] : await sessions.EndAllAsync(db, account.Id, SessionEnd.Deactivated, ActorId(context), cancellation);
        await db.AuditAsync(context, active ? AuditKind.UserActivated : AuditKind.UserDeactivated,
            HubAudit.Person(account.Id, await HubAudit.NameAsync(db, account.Id)));
        await db.SaveChangesAsync(cancellation);
        await transaction.CommitAsync(cancellation);
        sessions.Refuse(ended);
        var profile = await db.UserProfiles.AsNoTracking().FirstOrDefaultAsync(row => row.UserId == account.Id, cancellation);
        return Results.Ok(View(account, profile, role, sessions.Now));
    }

    // ── Suspending, restricting and unlocking ────────────────────────────────

    private sealed record SuspensionRequest(DateTimeOffset? Until, string? Reason);
    private sealed record RestrictionRequest(bool? Restricted, string? Reason);
    private static readonly TimeSpan LongestSuspension = TimeSpan.FromDays(366);

    /// <summary>
    /// Keeps someone out until a date, and signs them out everywhere now. It ends by itself; an empty date ends it
    /// early. Deactivating is the open-ended version.
    /// </summary>
    private static async Task<IResult> SuspendAsync(string id, SuspensionRequest request, HttpContext context,
        IAntiforgery antiforgery, HubIdentityDb db, UserManager<IdentityUser> users, HubSessions sessions,
        CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var now = sessions.Now;
        var reason = Collapse(request.Reason);
        var errors = new Dictionary<string, string[]>();
        if (request.Until is { } date && (date <= now || date > now + LongestSuspension))
            errors["until"] = ["Choose a date in the next 12 months."];
        if (request.Until is not null) CheckReason(reason, errors);
        if (errors.Count > 0) return Results.ValidationProblem(errors);
        var account = await users.FindByIdAsync(id);
        if (account is null) return Results.NotFound();
        var role = HubRole.KeyOf(await users.GetRolesAsync(account));
        if (!AdminAccess.MayManage(context, role)) return AdminAccess.AdministratorOnly();
        if (request.Until is not null)
        {
            if (account.Id == ActorId(context)) return Problem(409, "self-suspension", "You can't suspend your own account.");
            if (role == HubRole.AdministratorKey && !await AnotherActiveAdministratorAsync(account, users, db, now, cancellation))
                return Problem(409, "last-administrator", "Keep at least one active administrator.");
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellation);
        var profile = await ProfileAsync(db, account.Id, cancellation);
        var person = HubAudit.Person(account.Id, await HubAudit.NameAsync(db, account.Id));
        HubUserSession[] ended = [];
        if (request.Until is { } until)
        {
            profile.SuspendedUntil = until;
            profile.SuspendedReason = reason;
            // The stamp also refuses a sign-in that was completing at this very moment. An invitation that hasn't been
            // accepted depends on it, so that is left alone.
            if (await users.HasPasswordAsync(account)) Ensure(await users.UpdateSecurityStampAsync(account));
            ended = await sessions.EndAllAsync(db, account.Id, SessionEnd.Suspended, ActorId(context), cancellation);
            await db.AuditAsync(context, AuditKind.UserSuspended, person, $"Until {until.UtcDateTime:yyyy-MM-dd HH:mm} UTC; {reason}");
        }
        else
        {
            // One that has already run out leaves nothing to record.
            if (profile.IsSuspended(now)) await db.AuditAsync(context, AuditKind.SuspensionEnded, person);
            profile.SuspendedUntil = null;
            profile.SuspendedReason = null;
        }
        await db.SaveChangesAsync(cancellation);
        await transaction.CommitAsync(cancellation);
        sessions.Refuse(ended);
        return Results.Ok(View(account, profile, role, now));
    }

    /// <summary>A restricted person signs in and looks around as usual, but the server runs no report for them.</summary>
    private static async Task<IResult> RestrictAsync(string id, RestrictionRequest request, HttpContext context,
        IAntiforgery antiforgery, HubIdentityDb db, UserManager<IdentityUser> users, HubSessions sessions,
        CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        if (request.Restricted is not bool restricted)
            return Results.ValidationProblem(new Dictionary<string, string[]> { ["restricted"] = ["Specify true or false."] });
        var reason = Collapse(request.Reason);
        var errors = new Dictionary<string, string[]>();
        if (restricted) CheckReason(reason, errors);
        if (errors.Count > 0) return Results.ValidationProblem(errors);
        var account = await users.FindByIdAsync(id);
        if (account is null) return Results.NotFound();
        var role = HubRole.KeyOf(await users.GetRolesAsync(account));
        if (!AdminAccess.MayManage(context, role)) return AdminAccess.AdministratorOnly();
        if (restricted && account.Id == ActorId(context))
            return Problem(409, "self-restriction", "You can't restrict your own account.");

        var profile = await ProfileAsync(db, account.Id, cancellation);
        if (restricted || profile.Restricted)
            await db.AuditAsync(context, restricted ? AuditKind.UserRestricted : AuditKind.RestrictionRemoved,
                HubAudit.Person(account.Id, await HubAudit.NameAsync(db, account.Id)), restricted ? reason : null);
        profile.Restricted = restricted;
        profile.RestrictedReason = restricted ? reason : null;
        await db.SaveChangesAsync(cancellation);
        return Results.Ok(View(account, profile, role, sessions.Now));
    }

    /// <summary>Lets someone who was locked out by wrong passwords try again now, instead of in a few minutes.</summary>
    private static async Task<IResult> UnlockAsync(string id, HttpContext context, IAntiforgery antiforgery,
        HubIdentityDb db, UserManager<IdentityUser> users, HubSessions sessions, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var account = await users.FindByIdAsync(id);
        if (account is null) return Results.NotFound();
        var role = HubRole.KeyOf(await users.GetRolesAsync(account));
        if (!AdminAccess.MayManage(context, role)) return AdminAccess.AdministratorOnly();
        if (account.LockoutEnd == EmployeeAdministration.DisabledUntil)
            return Problem(409, "inactive", "This account is inactive. Activate it instead.");
        if (IsLocked(account))
        {
            await using var transaction = await db.Database.BeginTransactionAsync(cancellation);
            await db.AuditAsync(context, AuditKind.UserUnlocked, HubAudit.Person(account.Id, await HubAudit.NameAsync(db, account.Id)));
            Ensure(await users.SetLockoutEndDateAsync(account, null));
            Ensure(await users.ResetAccessFailedCountAsync(account));
            await db.SaveChangesAsync(cancellation);
            await transaction.CommitAsync(cancellation);
        }
        var profile = await db.UserProfiles.AsNoTracking().FirstOrDefaultAsync(row => row.UserId == account.Id, cancellation);
        return Results.Ok(View(account, profile, role, sessions.Now));
    }

    private static void CheckReason(string reason, Dictionary<string, string[]> errors)
    {
        if (reason.Length == 0) errors["reason"] = ["Enter a reason. Other administrators see it."];
        else if (reason.Length > HubUserProfile.MaxReason) errors["reason"] = [$"Use at most {HubUserProfile.MaxReason} characters."];
    }

    /// <summary>The person's profile, added now for an account that never had one.</summary>
    private static async Task<HubUserProfile> ProfileAsync(HubIdentityDb db, string id, CancellationToken cancellation)
    {
        if (await db.UserProfiles.FindAsync([id], cancellation) is { } profile) return profile;
        profile = new HubUserProfile { UserId = id, FullName = "" };
        db.UserProfiles.Add(profile);
        return profile;
    }

    /// <summary>Locked for a few minutes by wrong passwords, as opposed to deactivated. Identity keeps this on the real clock.</summary>
    internal static bool IsLocked(IdentityUser account) =>
        account.LockoutEnd > DateTimeOffset.UtcNow && account.LockoutEnd != EmployeeAdministration.DisabledUntil;

    /// <summary>Issues a fresh invitation link for someone who has not yet chosen a password. Earlier links stop working.</summary>
    private static async Task<IResult> ReissueInvitationAsync(string id, HttpContext context, IAntiforgery antiforgery,
        HubIdentityDb db, UserManager<IdentityUser> users)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var account = await users.FindByIdAsync(id);
        if (account is null) return Results.NotFound();
        if (!AdminAccess.MayManage(context, HubRole.KeyOf(await users.GetRolesAsync(account)))) return AdminAccess.AdministratorOnly();
        if (await users.HasPasswordAsync(account))
            return Problem(409, "invitation-accepted", "This person has already set a password.");
        await db.AuditAsync(context, AuditKind.InvitationCreated,
            HubAudit.Person(account.Id, await HubAudit.NameAsync(db, account.Id)));
        Ensure(await users.UpdateSecurityStampAsync(account));
        var token = await users.GenerateUserTokenAsync(account, TokenOptions.DefaultProvider, InvitationPurpose);
        return Results.Ok(new { userId = account.Id, token });
    }

    /// <summary>The invited person chooses a password. The link works once, and only until a password exists.</summary>
    private static async Task<IResult> AcceptInvitationAsync(InvitationRequest request, HttpContext context,
        IAntiforgery antiforgery, HubIdentityDb db, UserManager<IdentityUser> users)
    {
        if (!context.Request.IsHttps || !await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        var invalid = Problem(400, "invitation-invalid",
            "This invitation link is invalid or has expired. Ask your administrator for a new one.");
        if (string.IsNullOrEmpty(request.UserId) || string.IsNullOrEmpty(request.Token) || request.Token.Length > 2048
            || string.IsNullOrEmpty(request.Password) || request.Password.Length > 1024) return invalid;
        var account = await users.FindByIdAsync(request.UserId);
        if (account is null || await users.HasPasswordAsync(account) || account.LockoutEnd == EmployeeAdministration.DisabledUntil
            || !await users.VerifyUserTokenAsync(account, TokenOptions.DefaultProvider, InvitationPurpose, request.Token))
            return invalid;
        var added = await users.AddPasswordAsync(account, request.Password);
        if (!added.Succeeded) return Results.ValidationProblem(IdentityErrors(added));
        account.EmailConfirmed = true;
        await db.AuditAsync(context, AuditKind.InvitationAccepted,
            HubAudit.Person(account.Id, await HubAudit.NameAsync(db, account.Id)), actor: account.Id);
        Ensure(await users.UpdateAsync(account));
        Ensure(await users.UpdateSecurityStampAsync(account));
        return Results.NoContent();
    }

    // ── Rules ────────────────────────────────────────────────────────────────

    internal sealed record ValidUser(
        string FullName, string UserName, string Email, Guid? DepartmentId, string Access, string? Password,
        Dictionary<string, string[]> Errors, string? Role = null);

    private static string? ActorId(HttpContext context) => context.User.FindFirstValue(ClaimTypes.NameIdentifier);

    private static async Task<string?> DepartmentNameAsync(HubIdentityDb db, Guid? id, CancellationToken cancellation) =>
        id is null ? null : await db.Departments.Where(row => row.Id == id).Select(row => row.Name).FirstOrDefaultAsync(cancellation);

    /// <summary>Whether an administrator other than this one can sign in today: neither deactivated nor suspended.</summary>
    private static async Task<bool> AnotherActiveAdministratorAsync(IdentityUser account, UserManager<IdentityUser> users,
        HubIdentityDb db, DateTimeOffset now, CancellationToken cancellation)
    {
        var others = (await users.GetUsersInRoleAsync(HubRole.Administrator))
            .Where(row => row.Id != account.Id && row.LockoutEnd != EmployeeAdministration.DisabledUntil)
            .Select(row => row.Id).ToArray();
        var suspended = await db.UserProfiles.CountAsync(row => others.Contains(row.UserId) && row.SuspendedUntil > now, cancellation);
        return others.Length > suspended;
    }

    /// <summary>Gives the person this role in place of any other administration role. Report roles are left alone.</summary>
    private static async Task GiveRoleAsync(IdentityUser account, string key, UserManager<IdentityUser> users,
        RoleManager<IdentityRole> roles)
    {
        var held = await users.GetRolesAsync(account);
        foreach (var (other, name) in HubRole.Administration)
            if (other != key && held.Contains(name, StringComparer.OrdinalIgnoreCase))
                Ensure(await users.RemoveFromRoleAsync(account, name));
        if (key == HubRole.UserKey) return;
        var role = HubRole.Name(key);
        if (!await roles.RoleExistsAsync(role)) Ensure(await roles.CreateAsync(new IdentityRole(role)));
        if (!held.Contains(role, StringComparer.OrdinalIgnoreCase)) Ensure(await users.AddToRoleAsync(account, role));
    }

    /// <summary>Tells the administrators when someone is given an administration role.</summary>
    private static async Task AlertRoleAsync(HubAlerts alerts, HubIdentityDb db, HttpContext context, string id, string name, string role)
    {
        if (role == HubRole.UserKey) return;
        var by = ActorId(context) is { } actor ? await HubAudit.NameAsync(db, actor) : null;
        await alerts.RaiseAsync(AlertKind.RoleGranted, id, name, $"{HubRole.Name(role)}, given by {by ?? "an administrator"}");
    }

    /// <summary>Shape checks that need no database. Uniqueness and the department's existence are checked after.</summary>
    internal static ValidUser ValidateUser(UserRequest request, bool creating)
    {
        var errors = new Dictionary<string, string[]>();
        var fullName = Collapse(request.FullName);
        var userName = request.UserName?.Trim() ?? "";
        var email = request.Email?.Trim() ?? "";
        var access = request.Access?.Trim().ToLowerInvariant() ?? "";
        var role = request.Role?.Trim().ToLowerInvariant();
        if (role is not null && !HubRole.IsKey(role)) errors["role"] = ["Choose one of the roles."];

        if (fullName.Length == 0) errors["fullName"] = ["Enter the person's full name."];
        else if (fullName.Length > HubUserProfile.MaxFullName) errors["fullName"] = [$"Use at most {HubUserProfile.MaxFullName} characters."];

        if (userName.Length < 3) errors["userName"] = ["Use at least 3 characters."];
        else if (userName.Length > 256) errors["userName"] = ["Use at most 256 characters."];
        else if (!UserNamePattern().IsMatch(userName))
            errors["userName"] = ["Use letters, numbers and . _ - only, or the email address."];
        // A username that looks like an address must be the person's own address, so signing in
        // with "name or email" can never match two different people.
        else if (userName.Contains('@') && !string.Equals(userName, email, StringComparison.OrdinalIgnoreCase))
            errors["userName"] = ["A username containing @ must be the person's email address."];

        if (email.Length == 0) errors["email"] = ["Enter an email address."];
        else if (email.Length > 254 || !IsEmail(email)) errors["email"] = ["Enter a valid email address."];

        if (request.DepartmentId is null || request.DepartmentId == Guid.Empty) errors["departmentId"] = ["Choose a department."];

        if (creating)
        {
            if (access is not ("invite" or "password")) errors["access"] = ["Choose an invitation link or a password."];
            else if (access == "password" && string.IsNullOrEmpty(request.Password)) errors["password"] = ["Enter a password."];
            else if (request.Password?.Length > 1024) errors["password"] = ["Use at most 1024 characters."];
        }
        return new(fullName, userName, email, request.DepartmentId, access, request.Password, errors, role);
    }

    private static async Task CheckDirectoryAsync(ValidUser input, string? self, HubIdentityDb db,
        UserManager<IdentityUser> users, Dictionary<string, string[]> errors, CancellationToken cancellation)
    {
        if (await users.FindByNameAsync(input.UserName) is { } byName && byName.Id != self)
            errors["userName"] = ["This username is already in use."];
        // Sign-in accepts an email or a username, so neither may collide with the other kind either.
        else if (await users.FindByEmailAsync(input.UserName) is { } byNameAsEmail && byNameAsEmail.Id != self)
            errors["userName"] = ["This username is already someone's email address."];
        if (await users.FindByEmailAsync(input.Email) is { } byEmail && byEmail.Id != self)
            errors["email"] = ["This email address is already in use."];
        if (!await db.Departments.AnyAsync(row => row.Id == input.DepartmentId, cancellation))
            errors["departmentId"] = ["Choose a department."];
    }

    private static UserView View(IdentityUser account, HubUserProfile? profile, string role, DateTimeOffset now,
        DateTimeOffset? lastUsed = null) => new(
        account.Id, profile?.FullName ?? "", account.UserName ?? "", account.Email ?? "", profile?.DepartmentId,
        account.LockoutEnd != EmployeeAdministration.DisabledUntil, role == HubRole.AdministratorKey,
        InvitationPending: account.PasswordHash is null, role, IsLocked(account),
        // A suspension that has run out is no longer one.
        profile?.IsSuspended(now) == true ? profile.SuspendedUntil : null, profile?.IsSuspended(now) == true ? profile.SuspendedReason : null,
        profile?.Restricted == true, profile?.RestrictedReason, profile?.CreatedAt, lastUsed);

    /// <summary>Maps Identity's errors (password policy, duplicates) onto the form fields they belong to.</summary>
    internal static Dictionary<string, string[]> IdentityErrors(IdentityResult result) => result.Errors
        .GroupBy(error => error.Code.StartsWith("Password", StringComparison.Ordinal) ? "password"
            : error.Code.Contains("UserName", StringComparison.Ordinal) ? "userName"
            : error.Code.Contains("Email", StringComparison.Ordinal) ? "email" : "form")
        .ToDictionary(group => group.Key, group => group.Select(error => error.Description).ToArray());

    private static string Collapse(string? value) => WhitespacePattern().Replace(value?.Trim() ?? "", " ");

    private static bool IsEmail(string value) =>
        MailAddress.TryCreate(value, out var address) && address.Address == value && address.Host.Contains('.', StringComparison.Ordinal);

    private static IResult Problem(int status, string code, string detail) =>
        Results.Problem(detail, statusCode: status, extensions: new Dictionary<string, object?> { ["code"] = code });

    private static void Ensure(IdentityResult result)
    {
        if (!result.Succeeded) throw new InvalidOperationException(string.Join(", ", result.Errors.Select(error => error.Code)));
    }

    [GeneratedRegex(@"^[A-Za-z0-9._@+-]+$")]
    private static partial Regex UserNamePattern();

    [GeneratedRegex(@"\s+")]
    private static partial Regex WhitespacePattern();
}
