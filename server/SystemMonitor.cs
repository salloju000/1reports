using System.Diagnostics;
using System.Reflection;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// Looks at the system once a minute and keeps the last result for the dashboard: whether the Hub database answers
/// and how fast, and whether the reports can be read. Administrators get an alert when the reports stay unavailable.
/// </summary>
internal sealed class SystemMonitor(IServiceScopeFactory scopes, ICrystalReportCatalog catalog, HubAlerts alerts,
    TimeProvider clock, ILogger<SystemMonitor> logger) : BackgroundService
{
    internal static readonly TimeSpan Every = TimeSpan.FromMinutes(1);
    /// <summary>
    /// How long the reports may be unavailable before it is worth an alert. Reading them all after a restart can take
    /// longer (seconds a report), so while that is getting somewhere the time doesn't count.
    /// </summary>
    internal static readonly TimeSpan ReportsGrace = TimeSpan.FromMinutes(3);

    internal sealed record Reading(DateTimeOffset At, bool Database, int DatabaseMilliseconds, bool Reports);

    private Reading? last;
    private DateTimeOffset? reportsMissingSince;
    private CrystalProgress? reading;
    private bool alerted;

    internal Reading? Last => Volatile.Read(ref last);
    internal DateTimeOffset StartedAt { get; } = clock.GetUtcNow();

    /// <summary>The version of the app, and when it was built.</summary>
    internal static (string Version, DateTimeOffset? BuiltAt) Release { get; } = ReadRelease();

    private static (string, DateTimeOffset?) ReadRelease()
    {
        var assembly = typeof(SystemMonitor).Assembly;
        var version = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "1.0.0";
        // "1.0.0+5b4eafb…": the part after the plus is the last commit, which a build of newer changes would get wrong.
        var file = assembly.Location;
        return (version.Split('+')[0], file.Length > 0 && File.Exists(file) ? File.GetLastWriteTimeUtc(file) : null);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            await CheckAsync(stoppingToken);
            await Task.Delay(Every, stoppingToken);
        }
    }

    internal async Task CheckAsync(CancellationToken cancellation)
    {
        try
        {
            var watch = Stopwatch.StartNew();
            var database = await DatabaseAnswersAsync(cancellation);
            watch.Stop();
            var now = clock.GetUtcNow();
            var ready = catalog.Ready;
            Volatile.Write(ref last, new Reading(now, database, (int)Math.Max(1, watch.ElapsedMilliseconds), ready));

            var progress = catalog.Reading;
            if (progress is not null && progress != reading) reportsMissingSince = now;
            reading = progress;
            reportsMissingSince = ready ? null : reportsMissingSince ?? now;
            if (ready) alerted = false;
            else if (!alerted && now - reportsMissingSince >= ReportsGrace)
            {
                // Once for each time they go away, however long that lasts.
                alerted = true;
                await alerts.RaiseAsync(AlertKind.ReportsUnavailable, "reports", "Reports",
                    "The report folders or the report engine can't be read, so no one can open a report.");
            }
        }
        catch (Exception error) when (!cancellation.IsCancellationRequested)
        {
            logger.LogWarning("The system check failed ({Reason}).", error.GetType().Name);
        }
    }

    /// <summary>A real query, so the time is what the app's own requests wait for.</summary>
    private async Task<bool> DatabaseAnswersAsync(CancellationToken cancellation)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        timeout.CancelAfter(HealthEndpoints.DatabaseTimeout);
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
            await db.Roles.AsNoTracking().Select(row => row.Id).FirstOrDefaultAsync(timeout.Token);
            return true;
        }
        catch (Exception error) when (!cancellation.IsCancellationRequested)
        {
            logger.LogWarning("System check: the Hub database did not answer ({Reason}).", error.GetType().Name);
            return false;
        }
    }
}
