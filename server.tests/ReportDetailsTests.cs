using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Xunit;

public sealed class ReportDetailsTests
{
    private static readonly Guid Pouching = new("d3a1e0f0-0000-4000-8000-000000000009");
    private const string PouchPath = @"D:\Reports\Quality\Pouch_seal_strength.rpt";

    [Fact]
    public async Task OnlyAdministratorsSeeReportDetailsOrRenameReports()
    {
        await using var factory = CreateFactory();
        await SeedAsync(factory);
        using var worker = await WithCsrfAsync(Client(factory, "Employee", "pouch-1"));
        Assert.Equal(HttpStatusCode.Forbidden, (await worker.GetAsync("/api/admin/reports/pouch-qc/details")).StatusCode);
        using var rename = await worker.PutAsJsonAsync("/api/admin/reports/pouch-qc/title", new { title = "Mine" });
        Assert.Equal(HttpStatusCode.Forbidden, rename.StatusCode);
        // The file's location never reaches people who are not administrators.
        using var admin = await WithCsrfAsync(Client(factory, "Administrator", "admin"));
        await admin.PutAsync($"/api/admin/departments/{Pouching}/reports/pouch-qc", null);
        var detail = await worker.GetStringAsync("/api/reports/pouch-qc");
        Assert.DoesNotContain(".rpt", detail, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("Reports\\\\Quality", detail, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ARenamedReportShowsItsTitleEverywhereAndCanGoBackToItsFileName()
    {
        await using var factory = CreateFactory();
        await SeedAsync(factory);
        using var admin = await WithCsrfAsync(Client(factory, "Administrator", "admin"));
        await admin.PutAsync($"/api/admin/departments/{Pouching}/reports/pouch-qc", null);
        using var worker = Client(factory, "Employee", "pouch-1");

        using var renamed = await admin.PutAsJsonAsync("/api/admin/reports/pouch-qc/title", new { title = "  Pouch   seal test  " });
        Assert.Equal(HttpStatusCode.OK, renamed.StatusCode);
        Assert.Equal("Pouch seal test", (await renamed.Content.ReadFromJsonAsync<JsonDocument>())!.RootElement.GetProperty("name").GetString());

        // Every list and screen shows the new title, for everyone who can see the report.
        Assert.Equal("Pouch seal test", await NameIn(worker, "/api/reports"));
        Assert.Equal("Pouch seal test", await NameIn(admin, "/api/reports"));
        using (var workspace = await worker.GetFromJsonAsync<JsonDocument>("/api/workspace"))
            Assert.Equal("Pouch seal test", workspace!.RootElement.GetProperty("reports")[0].GetProperty("name").GetString());
        using (var detail = await worker.GetFromJsonAsync<JsonDocument>("/api/reports/pouch-qc"))
            Assert.Equal("Pouch seal test", detail!.RootElement.GetProperty("name").GetString());

        using (var details = await admin.GetFromJsonAsync<JsonDocument>("/api/admin/reports/pouch-qc/details"))
        {
            var root = details!.RootElement;
            Assert.True(root.GetProperty("renamed").GetBoolean());
            Assert.Equal("Pouch_seal_strength.rpt", root.GetProperty("fileName").GetString());
            Assert.Equal(PouchPath, root.GetProperty("path").GetString());
        }

        // An empty title shows the file name again.
        using var reset = await admin.PutAsJsonAsync("/api/admin/reports/pouch-qc/title", new { title = "" });
        Assert.Equal("Pouch_seal_strength", (await reset.Content.ReadFromJsonAsync<JsonDocument>())!.RootElement.GetProperty("name").GetString());
        Assert.Equal("Pouch_seal_strength", await NameIn(worker, "/api/reports"));
        using (var scope = factory.Services.CreateScope())
            Assert.Empty(scope.ServiceProvider.GetRequiredService<HubIdentityDb>().ReportTitles);
    }

    [Fact]
    public async Task TitlesThatAreTooLongOrForUnknownReportsAreRefused()
    {
        await using var factory = CreateFactory();
        await SeedAsync(factory);
        using var admin = await WithCsrfAsync(Client(factory, "Administrator", "admin"));
        using var tooLong = await admin.PutAsJsonAsync("/api/admin/reports/pouch-qc/title", new { title = new string('a', 121) });
        Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
        using var unknown = await admin.PutAsJsonAsync("/api/admin/reports/missing/title", new { title = "Anything" });
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync("/api/admin/reports/missing/details")).StatusCode);
    }

    [Fact]
    public async Task DetailsCountCompletedRunsAndNameWhoRanItLast()
    {
        await using var factory = CreateFactory();
        await SeedAsync(factory);
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
            var now = DateTimeOffset.UtcNow;
            db.ReportEvents.AddRange(
                new HubReportEvent("pouch-1", "pouch-qc", Guid.NewGuid(), "run-completed", now.AddDays(-40)),
                new HubReportEvent("pouch-1", "pouch-qc", Guid.NewGuid(), "run-completed", now.AddDays(-3)),
                new HubReportEvent("slit-1", "pouch-qc", Guid.NewGuid(), "run-completed", now.AddHours(-1)),
                new HubReportEvent("slit-1", "pouch-qc", Guid.NewGuid(), "run-failed", now),
                new HubReportEvent("slit-1", "pouch-qc", Guid.NewGuid(), "viewed", now),
                new HubReportEvent("slit-1", "slit-plan", Guid.NewGuid(), "run-completed", now));
            await db.SaveChangesAsync();
        }
        using var admin = Client(factory, "Administrator", "admin");
        using var details = await admin.GetFromJsonAsync<JsonDocument>("/api/admin/reports/pouch-qc/details");
        var usage = details!.RootElement.GetProperty("usage");
        Assert.Equal(3, usage.GetProperty("total").GetInt32());
        Assert.Equal(2, usage.GetProperty("last30Days").GetInt32());
        Assert.Equal(2, usage.GetProperty("people30Days").GetInt32());
        Assert.Equal("Slitting Operator", usage.GetProperty("lastRunBy").GetString());
    }

    // ── Harness ──────────────────────────────────────────────────────────────

    private static WebApplicationFactory<Program> CreateFactory()
    {
        var database = Guid.NewGuid().ToString();
        return new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseContentRoot(Path.GetFullPath("../../../../server", AppContext.BaseDirectory));
            builder.UseEnvironment("Development");
            builder.ConfigureTestServices(services =>
            {
                services.UseInMemoryHub(database);
                services.AddSingleton<ICrystalReportCatalog>(provider =>
                    new TitledCatalog(new FixedCatalog(), provider.GetRequiredService<ReportTitles>()));
                services.AddAuthentication(options => options.DefaultAuthenticateScheme = "Test")
                    .AddScheme<AuthenticationSchemeOptions, TestAuthentication>("Test", _ => { });
            });
        });
    }

    private static async Task SeedAsync(WebApplicationFactory<Program> factory)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
        await db.Database.EnsureCreatedAsync();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser>>();
        foreach (var (id, name) in new[] { ("pouch-1", "Pouch Operator"), ("slit-1", "Slitting Operator") })
        {
            await users.CreateAsync(new IdentityUser { Id = id, UserName = id, Email = $"{id}@plant.example" });
            db.UserProfiles.Add(new HubUserProfile { UserId = id, FullName = name, DepartmentId = Pouching });
        }
        await db.SaveChangesAsync();
    }

    private static HttpClient Client(WebApplicationFactory<Program> factory, string role, string user)
    {
        var client = factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false,
        });
        client.DefaultRequestHeaders.Add("X-Test-Role", role);
        client.DefaultRequestHeaders.Add("X-Test-User", user);
        return client;
    }

    private static async Task<HttpClient> WithCsrfAsync(HttpClient client)
    {
        using var csrf = await client.GetFromJsonAsync<JsonDocument>("/api/auth/csrf");
        client.DefaultRequestHeaders.Add("X-CSRF-TOKEN", csrf!.RootElement.GetProperty("token").GetString());
        return client;
    }

    private static async Task<string?> NameIn(HttpClient client, string route)
    {
        using var reports = await client.GetFromJsonAsync<JsonDocument>(route);
        return reports!.RootElement.EnumerateArray().First(row => row.GetProperty("id").GetString() == "pouch-qc")
            .GetProperty("name").GetString();
    }

    private sealed class FixedCatalog : ICrystalReportCatalog
    {
        public CrystalEntry[] Entries { get; } =
        [
            new("pouch-qc", "Pouch_seal_strength", "Quality", "v1", [], PouchPath, @"D:\Reports\Quality",
                ["QualityReader"], DateTime.UtcNow, "", "", []),
            new("slit-plan", "Slitting plan", "Production", "v1", [], @"D:\Reports\Production\Slitting plan.rpt",
                @"D:\Reports\Production", ["QualityReader"], DateTime.UtcNow, "", "", []),
        ];
        public bool Ready => true;
        public Microsoft.AspNetCore.Http.IResult OperatorStatus() => throw new NotSupportedException();
        public CrystalRoot[] Roots() => [];
        public CrystalBinding[] Bind(CrystalDataSource[] sources) => [];
        public void Rescan() { }
        public Task<CrystalInspection> InspectAsync(byte[] template, CancellationToken cancellation) => throw new NotSupportedException();
        public Task<Microsoft.AspNetCore.Http.IResult?> VerifyAsync(byte[] template, CrystalBinding connection,
            StoredCredential credential, string subject, CancellationToken cancellation) => throw new NotSupportedException();
        public Task<Microsoft.AspNetCore.Http.IResult> RenderAsync(CrystalEntry entry, CrystalRequest request, string subject,
            CancellationToken cancellation, Func<RenderStep, Task>? onStep = null) => throw new NotSupportedException();
        public Task<string[]> NeedsSetupAsync(CrystalBinding[] connections, CancellationToken cancellation) =>
            Task.FromResult(Array.Empty<string>());
    }

    private sealed class TestAuthentication(
        IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger,
        UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (!Request.Headers.TryGetValue("X-Test-Role", out var role))
                return Task.FromResult(AuthenticateResult.NoResult());
            var user = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, Request.Headers["X-Test-User"].ToString()), new Claim(ClaimTypes.Role, role.ToString())],
                Scheme.Name));
            return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(user, Scheme.Name)));
        }
    }
}
