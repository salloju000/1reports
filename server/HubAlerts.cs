using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

/// <summary>What an alert is about. The app words each kind itself.</summary>
internal static class AlertKind
{
    /// <summary>Too many wrong passwords locked an account.</summary>
    internal const string AccountLocked = "account-locked";
    /// <summary>Many failed sign-ins came from one address.</summary>
    internal const string FailuresFromAddress = "failures-from-address";
    /// <summary>An administrator signed in on a device or from an address not seen for them before.</summary>
    internal const string AdministratorNewPlace = "administrator-new-place";
    /// <summary>One person is signed in from several addresses at once.</summary>
    internal const string ManyAddresses = "many-addresses";
    internal const string RoleGranted = "role-granted";
    internal const string ReportsUnavailable = "reports-unavailable";
}

/// <summary>
/// Raises alerts for administrators. An alert is written after the thing it is about has been saved, on its own, and
/// a failure to write it is only logged: noticing something must never stop someone signing in.
/// </summary>
internal sealed class HubAlerts(IServiceScopeFactory scopes, TimeProvider clock, ILogger<HubAlerts> logger)
{
    internal const int FailuresPerAddress = 10;
    internal static readonly TimeSpan FailureWindow = TimeSpan.FromMinutes(15);
    internal const int ManyAddresses = 3;

    // One at a time, so two requests noticing the same thing at once raise one alert between them.
    private readonly SemaphoreSlim gate = new(1, 1);

    /// <summary>
    /// Adds an alert, or counts it again on the one that is still waiting to be reviewed. Within
    /// <paramref name="quiet"/> of the last time, it says nothing new and is left as it is.
    /// </summary>
    internal async Task RaiseAsync(string kind, string subject, string? name, string? detail, TimeSpan quiet = default)
    {
        try
        {
            await gate.WaitAsync();
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                await RaiseAsync(scope.ServiceProvider.GetRequiredService<HubIdentityDb>(), kind, subject, name, detail, quiet);
            }
            finally { gate.Release(); }
        }
        catch (Exception error)
        {
            logger.LogWarning("An alert ({Kind}) could not be saved ({Reason}).", kind, error.GetType().Name);
        }
    }

    private async Task RaiseAsync(HubIdentityDb db, string kind, string subject, string? name, string? detail, TimeSpan quiet)
    {
        var now = clock.GetUtcNow();
        var open = await db.Alerts.Where(row => row.Kind == kind && row.Subject == subject && row.ReviewedAt == null)
            .OrderByDescending(row => row.Id).FirstOrDefaultAsync();
        if (open is null)
        {
            db.Alerts.Add(new HubAlert
            {
                Kind = kind, Subject = subject, SubjectName = name, Detail = HubAudit.Fit(detail, HubAlert.MaxDetail),
                FirstAt = now, LastAt = now,
            });
        }
        else if (quiet > TimeSpan.Zero && now - open.LastAt < quiet) return;
        else
        {
            open.Count++;
            open.LastAt = now;
            open.SubjectName = name;
            open.Detail = HubAudit.Fit(detail, HubAlert.MaxDetail);
        }
        await db.SaveChangesAsync();
    }

    // ── What sign-ins are checked for ────────────────────────────────────────

    /// <summary>After a failed sign-in has been saved: was it one of many from the same address?</summary>
    internal async Task AfterFailureAsync(string? address)
    {
        if (address is null) return;
        await NoticeAsync(async db =>
        {
            var since = clock.GetUtcNow() - FailureWindow;
            var failures = await db.AuditEvents.CountAsync(row =>
                row.Kind == AuditKind.SignInFailed && row.At > since && row.IpAddress == address);
            if (failures >= FailuresPerAddress)
                await RaiseAsync(AlertKind.FailuresFromAddress, address, address,
                    $"{FailuresPerAddress} or more failed sign-ins within {FailureWindow.TotalMinutes:0} minutes", FailureWindow);
        });
    }

    /// <summary>After a sign-in has been saved: is it from somewhere new for an administrator, or one of many places?</summary>
    internal async Task AfterSignInAsync(HubUserSession session, string? name, bool administrator) => await NoticeAsync(async db =>
    {
        if (administrator && await NewPlaceAsync(db, session) is { } place)
            await RaiseAsync(AlertKind.AdministratorNewPlace, session.UserId, name, place);
        var now = clock.GetUtcNow();
        var addresses = await db.UserSessions
            .Where(row => row.UserId == session.UserId && row.EndedAt == null && row.ExpiresAt > now && row.IpAddress != null)
            .Select(row => row.IpAddress).Distinct().CountAsync();
        if (addresses >= ManyAddresses)
            await RaiseAsync(AlertKind.ManyAddresses, session.UserId, name, $"Signed in from {addresses} addresses at once");
    });

    /// <summary>
    /// What is new about where this session was opened, compared with the person's earlier sessions; null when nothing
    /// is, or when it is their first. A new version of the same browser is the same device.
    /// </summary>
    internal static async Task<string?> NewPlaceAsync(HubIdentityDb db, HubUserSession session)
    {
        var earlier = await db.UserSessions.AsNoTracking()
            .Where(row => row.UserId == session.UserId && row.Id != session.Id && row.CreatedAt < session.CreatedAt)
            .Select(row => new { row.IpAddress, row.Browser, row.Platform }).Distinct().ToListAsync();
        if (earlier.Count == 0) return null;
        var address = !earlier.Any(row => row.IpAddress == session.IpAddress);
        var device = !earlier.Any(row => row.Platform == session.Platform && BrowserName(row.Browser) == BrowserName(session.Browser));
        if (!address && !device) return null;
        var what = address && device ? "New device and address" : device ? "New device" : "New address";
        var where = string.Join(", ", new[]
        {
            new DeviceInfo(session.Browser, session.Platform, session.Device).Summary, session.IpAddress,
        }.Where(text => text is not null));
        return where.Length == 0 ? what : $"{what}: {where}";
    }

    private static string? BrowserName(string? browser) => browser?.TrimEnd("0123456789 ".ToCharArray());

    private async Task NoticeAsync(Func<HubIdentityDb, Task> check)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            await check(scope.ServiceProvider.GetRequiredService<HubIdentityDb>());
        }
        catch (Exception error)
        {
            logger.LogWarning("A sign-in could not be checked for alerts ({Reason}).", error.GetType().Name);
        }
    }
}
