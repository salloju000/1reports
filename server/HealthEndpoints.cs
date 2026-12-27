using System.Diagnostics;

/// <summary>
/// Which part of 1Reports is unavailable, for the sign-in screen to explain a failure: the API itself (no answer),
/// the Hub database, or the report catalog still starting. Anonymous, so it says only "ok" or not for each part and
/// never why; operators see the reason in the log.
/// </summary>
internal static class HealthEndpoints
{
    /// <summary>How long the database check may take before the database counts as unavailable.</summary>
    internal static readonly TimeSpan DatabaseTimeout = TimeSpan.FromSeconds(5);

    internal static void MapHealth(this WebApplication app)
    {
        app.MapGet("/api/health", CheckAsync).AllowAnonymous().RequireRateLimiting("health");
    }

    private static async Task<IResult> CheckAsync(HubIdentityDb db, ICrystalReportCatalog catalog,
        ILogger<HubIdentityDb> logger, CancellationToken cancellation)
    {
        var database = await CanReachAsync(db, logger, cancellation);
        var reports = catalog.Ready ? "ok" : "starting";
        var body = new
        {
            status = !database ? "unavailable" : reports == "ok" ? "ok" : "degraded",
            database = database ? "ok" : "unavailable",
            reports,
        };
        return Results.Json(body, statusCode: database ? StatusCodes.Status200OK : StatusCodes.Status503ServiceUnavailable);
    }

    private static async Task<bool> CanReachAsync(HubIdentityDb db, ILogger logger, CancellationToken cancellation)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        timeout.CancelAfter(DatabaseTimeout);
        try
        {
            return await db.Database.CanConnectAsync(timeout.Token);
        }
        catch (Exception error) when (error is not OperationCanceledException || !cancellation.IsCancellationRequested)
        {
            logger.LogWarning(error, "Health check: the Hub database is unavailable.");
            return false;
        }
    }

    /// <summary>
    /// Gives every response the id the server logs it under, so a person can quote it to support and an
    /// operator can find the matching log entries.
    /// </summary>
    internal static void UseRequestId(this WebApplication app)
    {
        app.Use(async (context, next) =>
        {
            context.Response.Headers["X-Request-Id"] = Activity.Current?.TraceId.ToString() ?? context.TraceIdentifier;
            await next(context);
        });
    }
}
