using System.Collections.Concurrent;
using System.Security.Claims;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// The titles administrators gave reports, kept in memory so every list and screen shows them without a
/// database read. Loaded when the app starts (and retried each minute until the table can be read, for
/// example when the release went live before its SQL ran); changed through <see cref="Set"/>.
/// </summary>
internal sealed class ReportTitles
{
    private readonly ConcurrentDictionary<string, string> titles = new(StringComparer.Ordinal);
    private int version;

    /// <summary>Changes whenever a title is set or removed, so cached lists know to rebuild.</summary>
    internal int Version => Volatile.Read(ref version);

    internal string? Get(string reportId) => titles.TryGetValue(reportId, out var title) ? title : null;

    internal void Load(IEnumerable<KeyValuePair<string, string>> rows)
    {
        titles.Clear();
        foreach (var (id, title) in rows) titles[id] = title;
        Interlocked.Increment(ref version);
    }

    internal void Set(string reportId, string? title)
    {
        if (title is null) titles.TryRemove(reportId, out _); else titles[reportId] = title;
        Interlocked.Increment(ref version);
    }
}

/// <summary>Reads the saved titles when the app starts; tries again each minute until it can.</summary>
internal sealed class ReportTitlesLoader(IServiceScopeFactory scopes, ReportTitles titles, ILogger<ReportTitlesLoader> logger)
    : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
                var rows = await db.ReportTitles.AsNoTracking()
                    .Select(row => new KeyValuePair<string, string>(row.ReportId, row.Title)).ToListAsync(stoppingToken);
                titles.Load(rows);
                return;
            }
            catch (Exception error) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning("Report titles could not be read yet ({Reason}); file names are shown meanwhile.",
                    error.GetType().Name);
            }
            await Task.Delay(TimeSpan.FromMinutes(1), stoppingToken);
        }
    }
}

/// <summary>
/// The report catalog as everyone sees it: each report under the title an administrator gave it, else its file
/// name, in title order. Everything else passes straight through to the catalog.
/// </summary>
internal sealed class TitledCatalog(ICrystalReportCatalog inner, ReportTitles titles) : ICrystalReportCatalog
{
    private sealed record Cache(CrystalEntry[] Source, int Version, CrystalEntry[] Result);
    private Cache cache = new([], -1, []);

    public CrystalEntry[] Entries
    {
        get
        {
            var source = inner.Entries;
            var current = titles.Version;
            var cached = Volatile.Read(ref cache);
            if (ReferenceEquals(cached.Source, source) && cached.Version == current) return cached.Result;
            var result = source.Select(entry => titles.Get(entry.Id) is { } title ? entry with { Name = title } : entry)
                .OrderBy(entry => entry.Name, StringComparer.OrdinalIgnoreCase).ToArray();
            Volatile.Write(ref cache, new Cache(source, current, result));
            return result;
        }
    }

    public bool Ready => inner.Ready;
    public DateTimeOffset? ScannedAt => inner.ScannedAt;
    public CrystalProgress? Reading => inner.Reading;
    public string[] Rejected => inner.Rejected;
    public IResult OperatorStatus() => inner.OperatorStatus();
    public CrystalRoot[] Roots() => inner.Roots();
    public CrystalBinding[] Bind(CrystalDataSource[] sources) => inner.Bind(sources);
    public void Rescan() => inner.Rescan();
    public Task<CrystalInspection> InspectAsync(byte[] template, CancellationToken cancellation) =>
        inner.InspectAsync(template, cancellation);
    public Task<IResult?> VerifyAsync(byte[] template, CrystalBinding connection, StoredCredential credential,
        string subject, CancellationToken cancellation) => inner.VerifyAsync(template, connection, credential, subject, cancellation);
    public Task<IResult> RenderAsync(CrystalEntry entry, CrystalRequest request, string subject, CancellationToken cancellation,
        Func<RenderStep, Task>? onStep = null) => inner.RenderAsync(entry, request, subject, cancellation, onStep);
    public Task<string[]> NeedsSetupAsync(CrystalBinding[] connections, CancellationToken cancellation) =>
        inner.NeedsSetupAsync(connections, cancellation);
}

/// <summary>
/// For administrators: where a report's file is, how much it is used, and the title it is shown under.
/// Renaming changes only the title people see; the file, favourites, access and history are untouched.
/// </summary>
internal static partial class ReportDetailsEndpoints
{
    internal static void MapReportDetails(this WebApplication app)
    {
        var admin = app.MapGroup("/api/admin/reports")
            .RequireAuthorization(AdminAccess.Administer);
        admin.MapGet("/{id}/details", DetailsAsync);
        admin.MapPut("/{id}/title", RenameAsync);
    }

    private sealed record TitleRequest(string? Title);

    private static async Task<IResult> DetailsAsync(string id, ICrystalReportCatalog catalog, HubIdentityDb db,
        CancellationToken cancellation)
    {
        if (!catalog.Ready) return Results.Problem("The report catalog is unavailable.", statusCode: 503);
        var entry = catalog.Entries.FirstOrDefault(row => row.Id == id);
        if (entry is null) return Results.NotFound();
        var since = DateTimeOffset.UtcNow.AddDays(-30);
        var runs = db.ReportEvents.Where(row => row.ReportId == id && row.Kind == "run-completed");
        var total = await runs.CountAsync(cancellation);
        var recent = await runs.Where(row => row.At >= since).CountAsync(cancellation);
        var people = await runs.Where(row => row.At >= since).Select(row => row.UserId).Distinct().CountAsync(cancellation);
        var last = await runs.OrderByDescending(row => row.At).Select(row => new
        {
            row.At,
            By = db.UserProfiles.Where(profile => profile.UserId == row.UserId).Select(profile => profile.FullName).FirstOrDefault()
                ?? db.Users.Where(user => user.Id == row.UserId).Select(user => user.Email).FirstOrDefault(),
        }).FirstOrDefaultAsync(cancellation);
        return Results.Ok(new
        {
            entry.Id,
            name = entry.Name,
            fileName = Path.GetFileName(entry.Path),
            path = entry.Path,
            folder = entry.Root,
            fileUpdatedAt = entry.UpdatedAt,
            renamed = !string.Equals(entry.Name, Path.GetFileNameWithoutExtension(entry.Path), StringComparison.Ordinal),
            usage = new { total, last30Days = recent, people30Days = people, lastRunAt = last?.At, lastRunBy = last?.By },
        });
    }

    private static async Task<IResult> RenameAsync(string id, TitleRequest request, HttpContext context,
        ICrystalReportCatalog catalog, ReportTitles titles, HubIdentityDb db, IAntiforgery antiforgery,
        CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return Results.BadRequest();
        if (!catalog.Ready) return Results.Problem("The report catalog is unavailable.", statusCode: 503);
        var entry = catalog.Entries.FirstOrDefault(row => row.Id == id);
        if (entry is null) return Results.NotFound();
        var fileName = Path.GetFileNameWithoutExtension(entry.Path);
        var title = Spaces().Replace(request.Title ?? "", " ").Trim();
        if (title.Length > HubReportTitle.MaxTitle)
            return Problem($"Use {HubReportTitle.MaxTitle} characters or fewer.");
        if (title.Any(char.IsControl)) return Problem("Remove the special characters from the title.");
        // An empty title, or the file name itself, goes back to showing the file name.
        var custom = title.Length == 0 || title == fileName ? null : title;
        var row = await db.ReportTitles.FirstOrDefaultAsync(item => item.ReportId == id, cancellation);
        if (custom is null)
        {
            if (row is not null) db.ReportTitles.Remove(row);
        }
        else
        {
            if (row is null) db.ReportTitles.Add(row = new HubReportTitle { ReportId = id });
            row.Title = custom;
            row.UpdatedAt = DateTimeOffset.UtcNow;
            row.UpdatedBy = context.User.FindFirstValue(ClaimTypes.NameIdentifier);
        }
        if (HubAudit.Changes(("Title", entry.Name, custom ?? fileName)) is { } changes)
            await db.AuditAsync(context, AuditKind.ReportRenamed, HubAudit.Report(id, custom ?? fileName), changes);
        await db.SaveChangesAsync(cancellation);
        titles.Set(id, custom);
        return Results.Ok(new { name = custom ?? fileName, renamed = custom is not null });
    }

    private static IResult Problem(string message) =>
        Results.ValidationProblem(new Dictionary<string, string[]> { ["title"] = [message] });

    [GeneratedRegex(@"\s+")]
    private static partial Regex Spaces();
}
