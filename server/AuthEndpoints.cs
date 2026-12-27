using System.Security.Claims;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

internal static class AuthEndpoints
{
    internal static void MapHubAuthentication(this WebApplication app)
    {
        var auth = app.MapGroup("/api/auth");

        auth.MapGet("/csrf", (HttpContext context, IAntiforgery antiforgery) =>
            context.Request.IsHttps
                ? Results.Ok(new { token = antiforgery.GetAndStoreTokens(context).RequestToken })
                : Results.BadRequest())
            .AllowAnonymous();

        auth.MapPost("/login", LoginAsync).AllowAnonymous().RequireRateLimiting("sign-in");
        auth.MapPost("/logout", LogoutAsync);
        auth.MapGet("/me", async (HttpContext context, UserManager<IdentityUser> users, HubIdentityDb db) =>
        {
            var user = await users.GetUserAsync(context.User);
            if (user is null) return Results.Unauthorized();
            var profile = await db.UserProfiles.AsNoTracking().FirstOrDefaultAsync(row => row.UserId == user.Id);
            var department = profile?.DepartmentId is Guid id
                ? await db.Departments.AsNoTracking().Where(row => row.Id == id)
                    .Select(row => new { row.Id, row.Name }).FirstOrDefaultAsync()
                : null;
            var roles = await users.GetRolesAsync(user);
            var role = HubRole.KeyOf(roles);
            return Results.Ok(new
            {
                id = user.Id,
                email = user.Email,
                userName = user.UserName,
                fullName = profile?.FullName ?? "",
                department,
                preferences = AccountEndpoints.Preferences(profile),
                organization = await OrganizationEndpoints.ReadAsync(db, context.RequestAborted),
                roles,
                role,
                // What the administration screens may offer; every request is still checked on its own.
                permissions = AdminAccess.Permissions(role),
                restricted = profile?.Restricted == true,
            });
        });
    }

    private static async Task<IResult> LoginAsync(
        LoginRequest request,
        HttpContext context,
        IAntiforgery antiforgery,
        UserManager<IdentityUser> users,
        SignInManager<IdentityUser> signIn,
        HubIdentityDb db,
        HubSessions sessions,
        HubAlerts alerts)
    {
        if (!context.Request.IsHttps || !await antiforgery.IsRequestValidAsync(context))
            return Results.BadRequest();
        if (string.IsNullOrWhiteSpace(request.Email) || request.Email.Length > 254 ||
            string.IsNullOrEmpty(request.Password) || request.Password.Length > 1024)
            return Results.BadRequest();

        // People sign in with their email address or their username.
        var identifier = request.Email.Trim();
        var user = await users.FindByEmailAsync(identifier) ?? await users.FindByNameAsync(identifier);
        var device = DeviceInfo.Parse(context.Request.Headers.UserAgent).Summary;
        if (user is null)
        {
            // What was typed is not kept: people sometimes type their password in the name box.
            await db.AuditAsync(context, AuditKind.SignInFailed, new AuditTarget("user", null, "Unknown account"),
                Because("no such account", device), anonymous: true);
            await db.SaveChangesAsync();
            await alerts.AfterFailureAsync(HubSessions.Address(context));
            return Results.Unauthorized();
        }

        var person = HubAudit.Person(user.Id, await HubAudit.NameAsync(db, user.Id));
        var wasLocked = PeopleEndpoints.IsLocked(user);
        var result = await signIn.CheckPasswordSignInAsync(user, request.Password, lockoutOnFailure: true);
        if (!result.Succeeded)
        {
            var reason = user.LockoutEnd == EmployeeAdministration.DisabledUntil ? "the account is inactive"
                : result.IsLockedOut ? "locked after too many wrong passwords"
                : result.IsNotAllowed ? "the invitation has not been accepted" : "wrong password";
            await db.AuditAsync(context, AuditKind.SignInFailed, person, Because(reason, device), anonymous: true);
            await db.SaveChangesAsync();
            if (!wasLocked && PeopleEndpoints.IsLocked(user))
                await alerts.RaiseAsync(AlertKind.AccountLocked, user.Id, person.Name, "Too many wrong passwords");
            await alerts.AfterFailureAsync(HubSessions.Address(context));
            return Results.Unauthorized();
        }

        // Only someone who knows the password gets this far, so they may be told that the account is suspended.
        var profile = await db.UserProfiles.AsNoTracking().FirstOrDefaultAsync(row => row.UserId == user.Id);
        if (profile?.IsSuspended(sessions.Now) == true)
        {
            await db.AuditAsync(context, AuditKind.SignInFailed, person, Because("the account is suspended", device), anonymous: true);
            await db.SaveChangesAsync();
            return Results.Problem("This account is suspended.", statusCode: StatusCodes.Status403Forbidden,
                extensions: new Dictionary<string, object?> { ["code"] = "suspended", ["until"] = profile.SuspendedUntil });
        }

        // Signing in again in the same browser replaces the session it had.
        HubUserSession[] replaced = [];
        if (HubSessions.Current(context) is { } previous &&
            await db.UserSessions.FirstOrDefaultAsync(row => row.Id == previous && row.EndedAt == null) is { } old)
        {
            sessions.End(old, SessionEnd.Replaced, null);
            replaced = [old];
        }
        var (session, ticket) = sessions.Start(db, user.Id, context);
        await db.AuditAsync(context, AuditKind.SignedIn, person, device, actor: user.Id, session: session.Id);
        await db.SaveChangesAsync();
        sessions.Refuse(replaced);
        await signIn.SignInWithClaimsAsync(user, ticket, [new Claim("amr", "pwd")]);
        await alerts.AfterSignInAsync(session, person.Name, await users.IsInRoleAsync(user, HubRole.Administrator));
        return Results.NoContent();
    }

    private static string Because(string reason, string? device) => device is null ? reason : $"{reason}; {device}";

    private static async Task<IResult> LogoutAsync(
        HttpContext context, IAntiforgery antiforgery, SignInManager<IdentityUser> signIn, HubIdentityDb db, HubSessions sessions)
    {
        if (!context.Request.IsHttps || !await antiforgery.IsRequestValidAsync(context))
            return Results.BadRequest();

        // The session is closed here as well as in the browser, so a copy of the cookie is no use afterwards.
        if (HubSessions.Current(context) is { } id &&
            await db.UserSessions.FirstOrDefaultAsync(row => row.Id == id && row.EndedAt == null) is { } session)
        {
            sessions.End(session, SessionEnd.SignedOut, session.UserId);
            await db.AuditAsync(context, AuditKind.SignedOut,
                HubAudit.Person(session.UserId, await HubAudit.NameAsync(db, session.UserId)));
            await db.SaveChangesAsync();
            sessions.Refuse(session);
        }
        await signIn.SignOutAsync();
        return Results.NoContent();
    }

    private sealed record LoginRequest(string? Email, string? Password);
}
