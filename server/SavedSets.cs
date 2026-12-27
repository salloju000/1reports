using System.Security.Claims;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// A date in a saved set that moves with the day the set is used, such as "@yesterday". With a time it reads
/// "@yesterdayT06:00:00". The app turns it into a date before a run (src/services/savedSets.ts), so a run itself
/// never carries one.
/// </summary>
internal static partial class MovingDate
{
    [GeneratedRegex("^@(today|yesterday|7-days-ago|month-start|month-end|last-month-start|last-month-end)(T([01][0-9]|2[0-3])(:[0-5][0-9]){1,2})?$",
        RegexOptions.CultureInvariant)]
    private static partial Regex Pattern();

    /// <summary>Whether this is a marker a parameter of this kind can use: a Date has no time, a DateTime needs one.</summary>
    internal static bool Fits(string kind, string text) =>
        kind is "Date" or "DateTime" && !text.EndsWith('\n') && Pattern().Match(text) is { Success: true } match
            && match.Groups[2].Success == (kind == "DateTime");

    /// <summary>
    /// A schedule's values with each marker turned into its date on this day, as the app does before a run
    /// (resolveMoving). "First day of this month" up to "Yesterday" means the whole month before when the day is the
    /// 1st: it would otherwise start after it ends, and a monthly total would be missing its last day for good.
    /// </summary>
    internal static Dictionary<string, JsonElement> Resolve(CrystalPrompt[] prompts, Dictionary<string, JsonElement> values, DateOnly day)
    {
        var kinds = prompts.ToDictionary(prompt => prompt.Name, prompt => prompt.Kind);
        var dated = values.Where(item => kinds.GetValueOrDefault(item.Key) is "Date" or "DateTime").ToDictionary();
        var used = dated.Values.SelectMany(Texts).Select(text => Pattern().Match(text)).Where(match => match.Success)
            .Select(match => match.Groups[1].Value).ToHashSet();
        var month = new DateOnly(day.Year, day.Month, 1);
        if (day.Day == 1 && used.Contains("yesterday") && !used.Contains("today")) month = month.AddMonths(-1);
        return values.ToDictionary(item => item.Key, item => dated.ContainsKey(item.Key) ? Replace(item.Value) : item.Value);

        static IEnumerable<string> Texts(JsonElement value) => value.ValueKind switch
        {
            JsonValueKind.String => [value.GetString()!],
            JsonValueKind.Array => value.EnumerateArray().SelectMany(Texts),
            JsonValueKind.Object => value.EnumerateObject().SelectMany(item => Texts(item.Value)),
            _ => [],
        };
        JsonElement Replace(JsonElement value) => value.ValueKind switch
        {
            JsonValueKind.String => JsonSerializer.SerializeToElement(Date(value.GetString()!)),
            JsonValueKind.Array => JsonSerializer.SerializeToElement(value.EnumerateArray().Select(Replace)),
            JsonValueKind.Object => JsonSerializer.SerializeToElement(value.EnumerateObject().ToDictionary(item => item.Name, item => Replace(item.Value))),
            _ => value,
        };
        string Date(string text)
        {
            if (Pattern().Match(text) is not { Success: true } match) return text;
            var date = match.Groups[1].Value switch
            {
                "yesterday" => day.AddDays(-1),
                "7-days-ago" => day.AddDays(-7),
                "month-start" => month,
                "month-end" => new DateOnly(day.Year, day.Month, 1).AddMonths(1).AddDays(-1),
                "last-month-start" => new DateOnly(day.Year, day.Month, 1).AddMonths(-1),
                "last-month-end" => new DateOnly(day.Year, day.Month, 1).AddDays(-1),
                _ => day,
            };
            return date.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture) + match.Groups[2].Value;
        }
    }
}

/// <summary>Why a run failed, as kept with its record: a fixed code, so nothing about the database gets in.</summary>
internal static class RunFailure
{
    internal static string Code(IResult result) =>
        RenderStream.StatusOf(result) == StatusCodes.Status504GatewayTimeout ? "timeout"
        : result is ProblemHttpResult problem && problem.ProblemDetails.Extensions.TryGetValue("code", out var code)
            && code is string { Length: > 0 and <= HubReportEvent.MaxReason } known ? known
        : "report-engine";
}

/// <summary>
/// Parameters people save for a report, to run it with one click. A set belongs to whoever saved it and nobody else
/// sees it, unless an administrator shares theirs with everyone who can open the report. The sets come with the
/// report's details (<see cref="ListAsync"/>); these endpoints change them.
/// </summary>
internal static class SavedSetEndpoints
{
    internal const int MaxSets = 50, MaxValues = 32 * 1024;

    internal static void MapSavedSets(this WebApplication app)
    {
        var sets = app.MapGroup("/api/reports/{id}/sets")
            .RequireAuthorization(policy => policy.RequireAuthenticatedUser().RequireClaim(ClaimTypes.NameIdentifier));
        var limit = new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(CrystalEndpoints.MaxRenderRequestBytes);
        sets.MapPost("", CreateAsync).WithMetadata(limit);
        sets.MapPut("/{setId:guid}", ReplaceAsync).WithMetadata(limit);
        sets.MapDelete("/{setId:guid}", RemoveAsync);
    }

    internal sealed record SetRequest(string? Name, Dictionary<string, JsonElement>? Values, bool? Shared);
    internal sealed record SetView(Guid Id, string Name, JsonElement Values, bool Shared, string? By, bool Mine, bool CanChange);

    /// <summary>The person's own sets for a report they can open, then the shared ones.</summary>
    internal static async Task<SetView[]> ListAsync(HttpContext context, HubIdentityDb db, string reportId, CancellationToken cancellation)
    {
        var user = context.User.FindFirstValue(ClaimTypes.NameIdentifier)!;
        var rows = await db.SavedSets.AsNoTracking()
            .Where(row => row.ReportId == reportId && (row.UserId == user || row.Shared))
            .Select(row => new
            {
                Set = row,
                By = db.UserProfiles.Where(profile => profile.UserId == row.UserId).Select(profile => profile.FullName).FirstOrDefault(),
            }).ToArrayAsync(cancellation);
        return rows.OrderBy(row => row.Set.UserId != user).ThenBy(row => row.Set.Name, StringComparer.OrdinalIgnoreCase)
            .Select(row => View(context, row.Set, row.By)).ToArray();
    }

    private static SetView View(HttpContext context, HubSavedSet row, string? by)
    {
        var mine = row.UserId == context.User.FindFirstValue(ClaimTypes.NameIdentifier);
        return new(row.Id, row.Name, JsonSerializer.Deserialize<JsonElement>(row.Values), row.Shared,
            mine || string.IsNullOrEmpty(by) ? null : by, mine, MayChange(context, row));
    }

    /// <summary>A shared set is an administrator's to change, whoever saved it; any other belongs to its owner alone.</summary>
    private static bool MayChange(HttpContext context, HubSavedSet row) => row.Shared
        ? ReportAccess.IsAdministrator(context)
        : row.UserId == context.User.FindFirstValue(ClaimTypes.NameIdentifier);

    private static async Task<IResult> CreateAsync(string id, SetRequest request, HttpContext context, IAntiforgery antiforgery,
        ICrystalReportCatalog catalog, HubIdentityDb db, TimeProvider clock, CancellationToken cancellation)
    {
        var (entry, refused) = await OpenAsync(id, context, antiforgery, catalog, db, cancellation);
        if (refused is not null) return refused;
        var user = context.User.FindFirstValue(ClaimTypes.NameIdentifier)!;
        if (await db.SavedSets.CountAsync(row => row.UserId == user && row.ReportId == id, cancellation) >= MaxSets)
            return Problem("name", $"You have {MaxSets} saved sets for this report. Remove one first.");
        var set = new HubSavedSet { Id = Guid.NewGuid(), UserId = user, ReportId = id, Name = "", Values = "" };
        return await SaveAsync(set, entry!, request, context, db, clock, added: true, cancellation);
    }

    private static async Task<IResult> ReplaceAsync(string id, Guid setId, SetRequest request, HttpContext context, IAntiforgery antiforgery,
        ICrystalReportCatalog catalog, HubIdentityDb db, TimeProvider clock, CancellationToken cancellation)
    {
        var (entry, refused) = await OpenAsync(id, context, antiforgery, catalog, db, cancellation);
        if (refused is not null) return refused;
        var set = await FindAsync(id, setId, context, db, cancellation);
        if (set is null) return Results.NotFound();
        // Replacing is for the person whose set it is; someone else's shared set can only be removed.
        if (!MayChange(context, set) || set.UserId != context.User.FindFirstValue(ClaimTypes.NameIdentifier)) return Refused();
        return await SaveAsync(set, entry!, request, context, db, clock, added: false, cancellation);
    }

    private static async Task<IResult> RemoveAsync(string id, Guid setId, HttpContext context, IAntiforgery antiforgery,
        ICrystalReportCatalog catalog, HubIdentityDb db, CancellationToken cancellation)
    {
        var (entry, refused) = await OpenAsync(id, context, antiforgery, catalog, db, cancellation);
        if (refused is not null) return refused;
        var set = await FindAsync(id, setId, context, db, cancellation);
        if (set is null) return Results.NotFound();
        if (!MayChange(context, set)) return Refused();
        db.SavedSets.Remove(set);
        if (set.Shared) await db.AuditAsync(context, AuditKind.ParametersUnshared, HubAudit.Report(id, entry!.Name), set.Name);
        await db.SaveChangesAsync(cancellation);
        return Results.NoContent();
    }

    private static async Task<IResult> SaveAsync(HubSavedSet set, CrystalEntry entry, SetRequest request, HttpContext context,
        HubIdentityDb db, TimeProvider clock, bool added, CancellationToken cancellation)
    {
        var name = string.Join(' ', (request.Name ?? "").Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        if (name.Length == 0) return Problem("name", "Enter a name.");
        if (name.Length > HubSavedSet.MaxName) return Problem("name", $"Use {HubSavedSet.MaxName} characters or fewer.");
        if (name.Any(char.IsControl)) return Problem("name", "Remove the special characters from the name.");
        var shared = request.Shared == true;
        if (shared && !ReportAccess.IsAdministrator(context)) return Refused();
        if (CrystalCatalog.ValidateValues(entry.Prompts, request.Values, moving: true).Count > 0)
            return Problem("values", "Check the report's parameters, then save them again.");
        var values = JsonSerializer.Serialize(request.Values);
        if (values.Length > MaxValues) return Problem("values", "There are too many values to save.");
        // Compared as the database does, so "June" and "june" are one name.
        var lower = name.ToLower();
        if (await db.SavedSets.AnyAsync(row => row.UserId == set.UserId && row.ReportId == set.ReportId && row.Id != set.Id
                && row.Name.ToLower() == lower, cancellation))
            return NameTaken();
        var wasShared = set.Shared;
        (set.Name, set.Values, set.Shared, set.UpdatedAt) = (name, values, shared, clock.GetUtcNow());
        if (added) db.SavedSets.Add(set);
        // Only what other people see is an administrative action.
        if (shared || wasShared)
            await db.AuditAsync(context, shared ? AuditKind.ParametersShared : AuditKind.ParametersUnshared, HubAudit.Report(entry.Id, entry.Name), name);
        try { await db.SaveChangesAsync(cancellation); }
        // Saved twice at the same moment: the unique index decides.
        catch (DbUpdateException error) when (error.InnerException is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 }) { return NameTaken(); }
        return Results.Ok(View(context, set, null));
    }

    /// <summary>The report, if this person can open it; otherwise the answer to give.</summary>
    private static async Task<(CrystalEntry? Entry, IResult? Refused)> OpenAsync(string id, HttpContext context, IAntiforgery antiforgery,
        ICrystalReportCatalog catalog, HubIdentityDb db, CancellationToken cancellation)
    {
        if (!await antiforgery.IsRequestValidAsync(context)) return (null, Results.BadRequest());
        if (!catalog.Ready) return (null, Results.Problem("The report catalog is unavailable.", statusCode: 503));
        var entry = await ReportAccess.FindAsync(id, context, catalog, db, cancellation);
        return entry is null ? (null, Results.NotFound()) : (entry, null);
    }

    /// <summary>A set this person can see. Anyone else's private set is as good as missing, for administrators too.</summary>
    private static Task<HubSavedSet?> FindAsync(string id, Guid setId, HttpContext context, HubIdentityDb db, CancellationToken cancellation)
    {
        var user = context.User.FindFirstValue(ClaimTypes.NameIdentifier);
        return db.SavedSets.FirstOrDefaultAsync(row => row.Id == setId && row.ReportId == id && (row.UserId == user || row.Shared), cancellation);
    }

    private static IResult NameTaken() => Problem("name", "You already have a saved set with this name.");
    private static IResult Refused() => Results.Problem("Only an Administrator can share parameters or change shared ones.",
        statusCode: StatusCodes.Status403Forbidden);
    private static IResult Problem(string field, string message) =>
        Results.ValidationProblem(new Dictionary<string, string[]> { [field] = [message] });
}
