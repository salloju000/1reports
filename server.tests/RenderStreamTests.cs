using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Xunit;

/// <summary>A report run that asks for its steps hears each one as it finishes, then gets the file.</summary>
public sealed class RenderStreamTests
{
    private static readonly byte[] Pdf = Encoding.ASCII.GetBytes("%PDF-1.7\nfake report\n%%EOF");

    [Theory]
    [InlineData("opened", "opened", null)]
    [InlineData("connected", "connected", null)]
    [InlineData("formatted:12", "formatted", 12)]
    [InlineData("formatted", "formatted", null)]
    [InlineData("formatted:-3", "formatted", null)]
    [InlineData("formatted:abc", "formatted", null)]
    public void WorkerStepLinesAreRead(string text, string name, int? pages)
    {
        var step = CrystalCatalog.ParseStep(text);
        Assert.NotNull(step);
        Assert.Equal(name, step!.Name);
        Assert.Equal(pages, step.Pages);
    }

    [Theory]
    [InlineData("")]
    [InlineData("exported")]
    [InlineData("opened:extra:parts")]
    [InlineData("connected to PLANTDB as sa")]
    public void AnythingElseOnTheStepChannelIsIgnored(string text) => Assert.Null(CrystalCatalog.ParseStep(text));

    [Fact]
    public async Task EachStepArrivesAsItFinishesThenTheFile()
    {
        var catalog = new ScriptedCatalog(async onStep =>
        {
            Assert.NotNull(onStep);
            await onStep!(new RenderStep("checked"));
            await onStep(new RenderStep("opened"));
            await onStep(new RenderStep("connected"));
            await onStep(new RenderStep("formatted", 12));
            return Results.File(Pdf, "application/pdf");
        });
        await using var factory = CreateFactory(catalog);
        using var client = await ClientAsync(factory);

        using var response = await RunAsync(client, streamed: true);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(RenderStream.ContentType, response.Content.Headers.ContentType?.MediaType);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());

        var (events, file) = Split(await response.Content.ReadAsByteArrayAsync());
        Assert.Equal(["checked", "opened", "connected", "formatted"],
            events.Where(e => e.GetProperty("type").GetString() == "step").Select(e => e.GetProperty("step").GetString()));
        Assert.Equal(12, events.Single(e => e.TryGetProperty("pages", out _)).GetProperty("pages").GetInt32());
        // Times are the server's own, in order.
        var times = events.Select(e => e.GetProperty("elapsed").GetInt64()).ToArray();
        Assert.Equal(times.Order(), times);
        var header = events.Last();
        Assert.Equal("file", header.GetProperty("type").GetString());
        Assert.Equal("application/pdf", header.GetProperty("contentType").GetString());
        Assert.Equal(Pdf.Length, header.GetProperty("length").GetInt32());
        Assert.Equal(Pdf, file);
    }

    [Fact]
    public async Task AFailureAfterTheRunStartedArrivesAsAnEvent()
    {
        var catalog = new ScriptedCatalog(async onStep =>
        {
            await onStep!(new RenderStep("checked"));
            await onStep(new RenderStep("opened"));
            return CrystalCatalog.Failure(502, "datasource-signin-failed", "The report's saved database login was not accepted.");
        });
        await using var factory = CreateFactory(catalog);
        using var client = await ClientAsync(factory);

        using var response = await RunAsync(client, streamed: true);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var (events, file) = Split(await response.Content.ReadAsByteArrayAsync());
        Assert.Empty(file);
        var error = events.Last();
        Assert.Equal("error", error.GetProperty("type").GetString());
        Assert.Equal(502, error.GetProperty("status").GetInt32());
        Assert.Equal("datasource-signin-failed", error.GetProperty("code").GetString());
        Assert.Equal("The report's saved database login was not accepted.", error.GetProperty("detail").GetString());
    }

    [Fact]
    public async Task ATimeoutAfterTheRunStartedKeepsItsStatus()
    {
        var catalog = new ScriptedCatalog(async onStep =>
        {
            await onStep!(new RenderStep("checked"));
            return Results.StatusCode(504);
        });
        await using var factory = CreateFactory(catalog);
        using var client = await ClientAsync(factory);

        using var response = await RunAsync(client, streamed: true);
        var (events, _) = Split(await response.Content.ReadAsByteArrayAsync());
        Assert.Equal(504, events.Last().GetProperty("status").GetInt32());
        Assert.False(events.Last().TryGetProperty("code", out _));
    }

    [Fact]
    public async Task ARunRefusedBeforeItStartsAnswersWithItsPlainStatus()
    {
        var catalog = new ScriptedCatalog(_ => Task.FromResult(Results.StatusCode(429)));
        await using var factory = CreateFactory(catalog);
        using var client = await ClientAsync(factory);

        using var response = await RunAsync(client, streamed: true);
        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
    }

    [Fact]
    public async Task WithoutAskingForStepsNoStepsAreHeard()
    {
        var asked = (bool?)null;
        var catalog = new ScriptedCatalog(onStep =>
        {
            asked = onStep is not null;
            // Refused, so the test doesn't depend on recording the run (raw SQL the in-memory database lacks).
            return Task.FromResult(Results.StatusCode(429));
        });
        await using var factory = CreateFactory(catalog);
        using var client = await ClientAsync(factory);

        using var response = await RunAsync(client, streamed: false);
        Assert.False(asked);
        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
        Assert.NotEqual(RenderStream.ContentType, response.Content.Headers.ContentType?.MediaType);
    }

    [Fact]
    public async Task AnExcelDownloadIsNeverStreamed()
    {
        var workbook = new byte[] { 0x50, 0x4B, 0x03, 0x04, 1, 2, 3 };
        var catalog = new ScriptedCatalog(async onStep =>
        {
            Assert.Null(onStep);
            await Task.Yield();
            return Results.File(workbook, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        });
        await using var factory = CreateFactory(catalog);
        using var client = await ClientAsync(factory);

        using var response = await RunAsync(client, streamed: true, format: "xlsx");
        Assert.Equal("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(workbook, await response.Content.ReadAsByteArrayAsync());
    }

    // ── Harness ──────────────────────────────────────────────────────────────

    /// <summary>The JSON lines up to and including the file header (or error), and the bytes after it.</summary>
    private static (JsonElement[] Events, byte[] File) Split(byte[] body)
    {
        var events = new List<JsonElement>();
        var position = 0;
        while (position < body.Length)
        {
            var end = Array.IndexOf(body, (byte)'\n', position);
            Assert.True(end >= 0, "Every event ends with a line break.");
            var message = JsonDocument.Parse(body.AsMemory(position, end - position)).RootElement.Clone();
            events.Add(message);
            position = end + 1;
            var type = message.GetProperty("type").GetString();
            if (type == "file") return (events.ToArray(), body[position..]);
            if (type == "error") break;
        }
        return (events.ToArray(), body[position..]);
    }

    private static async Task<HttpResponseMessage> RunAsync(HttpClient client, bool streamed, string? format = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/reports/daily/render")
        {
            Content = JsonContent.Create(new { version = "v1", values = new { }, interactionId = Guid.NewGuid(), format }),
        };
        if (streamed) request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue(RenderStream.ContentType));
        return await client.SendAsync(request);
    }

    private static WebApplicationFactory<Program> CreateFactory(ScriptedCatalog catalog)
    {
        var database = Guid.NewGuid().ToString();
        return new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseContentRoot(Path.GetFullPath("../../../../server", AppContext.BaseDirectory));
            builder.UseEnvironment("Development");
            builder.ConfigureTestServices(services =>
            {
                services.UseInMemoryHub(database);
                services.AddSingleton<ICrystalReportCatalog>(catalog);
                services.AddAuthentication(options => options.DefaultAuthenticateScheme = "Test")
                    .AddScheme<AuthenticationSchemeOptions, TestAuthentication>("Test", _ => { });
            });
        });
    }

    private static async Task<HttpClient> ClientAsync(WebApplicationFactory<Program> factory)
    {
        var client = factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false,
        });
        client.DefaultRequestHeaders.Add("X-Test-User", "admin");
        using var csrf = await client.GetFromJsonAsync<JsonDocument>("/api/auth/csrf");
        client.DefaultRequestHeaders.Add("X-CSRF-TOKEN", csrf!.RootElement.GetProperty("token").GetString());
        return client;
    }

    /// <summary>One report, run by a script standing in for the Crystal worker.</summary>
    private sealed class ScriptedCatalog(Func<Func<RenderStep, Task>?, Task<IResult>> script) : ICrystalReportCatalog
    {
        public CrystalEntry[] Entries { get; } =
            [new("daily", "Daily production", "Production", "v1", [], "", "", [], DateTime.UtcNow, "", "", [])];
        public bool Ready => true;
        public IResult OperatorStatus() => throw new NotSupportedException();
        public CrystalRoot[] Roots() => [];
        public CrystalBinding[] Bind(CrystalDataSource[] sources) => [];
        public void Rescan() { }
        public Task<CrystalInspection> InspectAsync(byte[] template, CancellationToken cancellation) => throw new NotSupportedException();
        public Task<IResult?> VerifyAsync(byte[] template, CrystalBinding connection,
            StoredCredential credential, string subject, CancellationToken cancellation) => throw new NotSupportedException();
        public Task<IResult> RenderAsync(CrystalEntry entry, CrystalRequest request, string subject,
            CancellationToken cancellation, Func<RenderStep, Task>? onStep = null) => script(onStep);
        public Task<string[]> NeedsSetupAsync(CrystalBinding[] connections, CancellationToken cancellation) =>
            Task.FromResult(Array.Empty<string>());
    }

    /// <summary>Signs every request in as an administrator, who may run every report.</summary>
    private sealed class TestAuthentication(
        IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger,
        UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (!Request.Headers.TryGetValue("X-Test-User", out var user))
                return Task.FromResult(AuthenticateResult.NoResult());
            var principal = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, user.ToString()), new Claim(ClaimTypes.Role, "Administrator")],
                Scheme.Name));
            return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(principal, Scheme.Name)));
        }
    }
}
