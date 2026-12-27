using System.Collections.Concurrent;
using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

/// <summary>Why a session ended before it expired. The browser that held it is told, so it can say why.</summary>
internal static class SessionEnd
{
    internal const string SignedOut = "signed-out";
    /// <summary>The same browser signed in again.</summary>
    internal const string Replaced = "replaced";
    internal const string Administrator = "administrator";
    internal const string PasswordChanged = "password-changed";
    /// <summary>The person's role or sign-in name changed.</summary>
    internal const string AccountChanged = "account-changed";
    internal const string Deactivated = "deactivated";
    internal const string Suspended = "suspended";
}

/// <summary>
/// The server's own record of who is signed in. Signing in opens a row and puts its id in the cookie's encrypted
/// ticket; every request then checks that the row is still open, so ending a session here ends it for whoever holds
/// the cookie, on their next request. The id is kept in the ticket's properties rather than as a claim because
/// Identity rebuilds the claims each time it re-checks the account.
/// Open sessions are remembered in memory and read again every <see cref="Recheck"/>, in case another process
/// (the old one, while the site restarts) ended them.
/// </summary>
internal sealed class HubSessions(IServiceScopeFactory scopes, TimeProvider clock, ILogger<HubSessions> logger)
{
    internal static readonly TimeSpan Lifetime = TimeSpan.FromHours(8);
    /// <summary>Someone who has not used the app for this long is shown as idle. They stay signed in.</summary>
    internal static readonly TimeSpan IdleAfter = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan Recheck = TimeSpan.FromSeconds(30);
    /// <summary>How often a session's times are saved, however many requests it makes.</summary>
    private static readonly TimeSpan SaveEvery = TimeSpan.FromMinutes(1);
    internal const string TicketKey = ".hub.session";
    /// <summary>Sent by the app on requests it makes while nobody is using it, so they don't count as activity.</summary>
    internal const string IdleHeader = "X-Hub-Idle";
    internal const string EndedHeader = "X-Hub-Session-Ended";

    private sealed record Open(string UserId, DateTimeOffset ExpiresAt, DateTimeOffset CheckedAt,
        DateTimeOffset SeenAt, DateTimeOffset ActiveAt, DateTimeOffset SavedAt, string? EndReason = null);
    private readonly ConcurrentDictionary<Guid, Open> known = new();

    internal DateTimeOffset Now => clock.GetUtcNow();

    /// <summary>The session this request belongs to; null for a request that isn't signed in with the cookie.</summary>
    internal static Guid? Current(HttpContext context) => context.Features.Get<Marker>()?.Id;
    private sealed record Marker(Guid Id);

    // ── Signing in ───────────────────────────────────────────────────────────

    /// <summary>Adds the session's row to <paramref name="db"/> (the caller saves it) and makes its ticket.</summary>
    internal (HubUserSession Session, AuthenticationProperties Ticket) Start(HubIdentityDb db, string userId, HttpContext context)
    {
        var now = Now;
        var device = DeviceInfo.Parse(context.Request.Headers.UserAgent);
        var session = new HubUserSession
        {
            Id = Guid.NewGuid(), UserId = userId, CreatedAt = now, LastSeenAt = now, LastActiveAt = now,
            ExpiresAt = now + Lifetime, IpAddress = Address(context),
            Browser = device.Browser, Platform = device.Platform, Device = device.Kind,
        };
        db.UserSessions.Add(session);
        foreach (var (id, open) in known) if (open.ExpiresAt <= now) known.TryRemove(id, out _);
        var ticket = new AuthenticationProperties { IssuedUtc = now, ExpiresUtc = session.ExpiresAt };
        ticket.Items[TicketKey] = session.Id.ToString("N");
        return (session, ticket);
    }

    internal static string? Address(HttpContext context)
    {
        var address = context.Connection.RemoteIpAddress;
        return address is null ? null : (address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address).ToString();
    }

    // ── Every request ────────────────────────────────────────────────────────

    /// <summary>The cookie's check on each request: the session first, then Identity's own check of the account.</summary>
    internal static async Task ValidateAsync(CookieValidatePrincipalContext context)
    {
        // The health check must answer while the database is down, and doesn't care who is asking.
        if (context.HttpContext.Request.Path.StartsWithSegments("/api/health"))
        {
            context.RejectPrincipal();
            return;
        }
        var sessions = context.HttpContext.RequestServices.GetRequiredService<HubSessions>();
        var user = context.Principal?.FindFirstValue(ClaimTypes.NameIdentifier);
        if (user is null || !context.Properties.Items.TryGetValue(TicketKey, out var text) || !Guid.TryParse(text, out var id))
        {
            // Signed in before sessions were recorded: nothing here could end it, so it is not accepted.
            context.RejectPrincipal();
            return;
        }
        var idle = context.HttpContext.Request.Headers.ContainsKey(IdleHeader);
        var (open, reason) = await sessions.CheckAsync(id, user, idle, context.HttpContext.RequestAborted);
        if (open)
        {
            context.HttpContext.Features.Set(new Marker(id));
            await SecurityStampValidator.ValidatePrincipalAsync(context);
            if (context.Principal is not null) return;
            // The account changed in a way that ends its sessions without naming them.
            context.HttpContext.Features.Set<Marker>(null);
            reason = SessionEnd.AccountChanged;
            await sessions.EndQuietlyAsync(id, reason);
        }
        context.RejectPrincipal();
        if (reason is not null) context.Response.Headers[EndedHeader] = reason;
    }

    private async Task<(bool Open, string? Reason)> CheckAsync(Guid id, string user, bool idle, CancellationToken cancellation)
    {
        var now = Now;
        if (!known.TryGetValue(id, out var state) || (state.EndReason is null && now - state.CheckedAt >= Recheck))
        {
            // If the database can't be reached this throws: the request fails, but nobody is signed out for it.
            await using var scope = scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
            var row = await db.UserSessions.AsNoTracking().FirstOrDefaultAsync(item => item.Id == id, cancellation);
            if (row is null) return (false, null);
            var read = new Open(row.UserId, row.ExpiresAt, now, row.LastSeenAt, row.LastActiveAt, row.LastSeenAt,
                row.EndedAt is null ? null : row.EndReason ?? SessionEnd.Administrator);
            // Never replace "ended" with what was read a moment before it ended, nor newer times with older ones.
            state = known.AddOrUpdate(id, read, (_, current) => current.EndReason is not null ? current : read with
            {
                SeenAt = Later(read.SeenAt, current.SeenAt), ActiveAt = Later(read.ActiveAt, current.ActiveAt),
                SavedAt = Later(read.SavedAt, current.SavedAt),
            });
        }
        if (state.UserId != user) return (false, null);
        if (state.EndReason is not null) return (false, state.EndReason);
        if (state.ExpiresAt <= now) return (false, null);

        var save = false;
        var touched = known.AddOrUpdate(id, state, (_, current) =>
        {
            save = current.EndReason is null && now - current.SavedAt >= SaveEvery;
            return current with
            {
                SeenAt = Later(now, current.SeenAt), ActiveAt = idle ? current.ActiveAt : Later(now, current.ActiveAt),
                SavedAt = save ? now : current.SavedAt,
            };
        });
        if (touched.EndReason is not null) return (false, touched.EndReason);
        if (save) await SaveTimesAsync(id, touched);
        return (true, null);
    }

    private static DateTimeOffset Later(DateTimeOffset a, DateTimeOffset b) => a > b ? a : b;

    /// <summary>Saves when a session was last used. Only information, so a failure never fails the request.</summary>
    private async Task SaveTimesAsync(Guid id, Open state)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
            if (await db.UserSessions.FirstOrDefaultAsync(item => item.Id == id) is not { } row) return;
            row.LastSeenAt = state.SeenAt;
            row.LastActiveAt = state.ActiveAt;
            await db.SaveChangesAsync();
        }
        catch (Exception error)
        {
            logger.LogWarning("A session's last use could not be saved ({Reason}).", error.GetType().Name);
        }
    }

    // ── Ending ───────────────────────────────────────────────────────────────

    /// <summary>
    /// Marks a person's open sessions ended in <paramref name="db"/>. The caller saves, together with its audit
    /// record, and then calls <see cref="Refuse"/> so they stop working at once.
    /// </summary>
    internal async Task<HubUserSession[]> EndAllAsync(HubIdentityDb db, string userId, string reason, string? by,
        CancellationToken cancellation, Guid? except = null)
    {
        var now = Now;
        var open = await db.UserSessions
            .Where(row => row.UserId == userId && row.EndedAt == null && row.ExpiresAt > now && row.Id != except)
            .ToArrayAsync(cancellation);
        foreach (var session in open) End(session, reason, by);
        return open;
    }

    internal void End(HubUserSession session, string reason, string? by)
    {
        session.EndedAt = Now;
        session.EndReason = reason;
        session.EndedBy = by;
    }

    /// <summary>Refuses these sessions from now on. Call it once their end has been saved.</summary>
    internal void Refuse(params HubUserSession[] ended)
    {
        foreach (var row in ended)
        {
            var closed = new Open(row.UserId, row.ExpiresAt, Now, row.LastSeenAt, row.LastActiveAt, Now, row.EndReason);
            known.AddOrUpdate(row.Id, closed, (_, current) => current with { EndReason = row.EndReason });
        }
    }

    private async Task EndQuietlyAsync(Guid id, string reason)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
            if (await db.UserSessions.FirstOrDefaultAsync(item => item.Id == id && item.EndedAt == null) is not { } row) return;
            End(row, reason, null);
            await db.SaveChangesAsync();
            Refuse(row);
        }
        catch (Exception error)
        {
            // The request is refused either way; only the record of when it ended is missing.
            logger.LogWarning("The end of a session could not be saved ({Reason}).", error.GetType().Name);
        }
    }

    /// <summary>When a session was last seen and last used, including what has not been saved yet.</summary>
    internal (DateTimeOffset Seen, DateTimeOffset Active) Times(HubUserSession row) =>
        known.TryGetValue(row.Id, out var open)
            ? (Later(open.SeenAt, row.LastSeenAt), Later(open.ActiveAt, row.LastActiveAt))
            : (row.LastSeenAt, row.LastActiveAt);
}

/// <summary>The browser and kind of device behind a sign-in, as far as its user agent says.</summary>
internal sealed record DeviceInfo(string? Browser, string? Platform, string? Kind)
{
    /// <summary>In order: browsers built on Chrome also claim to be Chrome, and Chrome claims to be Safari.</summary>
    private static readonly (string Token, string Name)[] Browsers =
    [
        ("Edg/", "Edge"), ("EdgA/", "Edge"), ("EdgiOS/", "Edge"), ("OPR/", "Opera"), ("SamsungBrowser/", "Samsung Internet"),
        ("Firefox/", "Firefox"), ("FxiOS/", "Firefox"), ("CriOS/", "Chrome"), ("Chrome/", "Chrome"), ("Version/", "Safari"),
    ];

    internal static DeviceInfo Parse(string? agent)
    {
        if (string.IsNullOrWhiteSpace(agent)) return new(null, null, null);
        string? browser = null;
        foreach (var (token, name) in Browsers)
        {
            var at = agent.IndexOf(token, StringComparison.Ordinal);
            if (at < 0 || (name == "Safari" && !agent.Contains("Safari/", StringComparison.Ordinal))) continue;
            var version = new string(agent.Skip(at + token.Length).TakeWhile(char.IsAsciiDigit).Take(5).ToArray());
            browser = version.Length > 0 ? $"{name} {version}" : name;
            break;
        }
        bool Has(string text) => agent.Contains(text, StringComparison.Ordinal);
        var platform = Has("iPhone") ? "iPhone" : Has("iPad") ? "iPad" : Has("Android") ? "Android"
            : Has("Windows") ? "Windows" : Has("Macintosh") ? "macOS" : Has("CrOS") ? "ChromeOS" : Has("Linux") ? "Linux" : null;
        var kind = platform is "iPad" || (platform == "Android" && !Has("Mobile")) ? "Tablet"
            : platform is "iPhone" or "Android" ? "Phone" : platform is null ? null : "Computer";
        return new(browser, platform, kind);
    }

    /// <summary>"Chrome 143, Windows", or null when neither is known.</summary>
    internal string? Summary => (Browser, Platform) switch
    {
        (null, null) => null,
        (null, var platform) => platform,
        (var name, null) => name,
        var (name, platform) => $"{name}, {platform}",
    };
}
