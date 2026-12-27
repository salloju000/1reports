using System.Collections.Concurrent;
using System.Data;
using System.Data.Common;
using System.Net;
using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Xunit;

/// <summary>
/// The other tests use an in-memory database, which accepts queries that can't be written as SQL. These run the
/// administration pages' reads through the SQL Server provider with no server behind it, so such a query fails here
/// instead of on the live site. Whether the answers are right is for the other tests.
/// </summary>
public sealed class SqlTranslationTests
{
    [Fact]
    public async Task TheAdministrationReadsCanBeWrittenAsSql()
    {
        var commands = new NoServer();
        var options = new DbContextOptionsBuilder<HubIdentityDb>().UseSqlServer("Server=none;Database=none")
            .AddInterceptors(commands, new NoConnection()).Options;
        await using var hub = Hub(options);
        using var client = hub.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost") });

        foreach (var read in new[]
        {
            "overview?days=30&offset=330", "security", "alerts", "users", "departments", "sessions",
            "audit?group=people&person=a&search=a&before=9", "diagnostics",
        })
        {
            commands.Sent.Clear();
            using var response = await client.GetAsync($"/api/admin/{read}");
            Assert.True(response.StatusCode == HttpStatusCode.OK, $"{read} gave {response.StatusCode}");
            Assert.NotEmpty(commands.Sent);
        }

        // Asked only when there is something to ask about.
        await using var db = new HubIdentityDb(options);
        await HubAlerts.NewPlaceAsync(db, new HubUserSession { UserId = "a", IpAddress = "10.0.0.1" });
        await SessionEndpoints.PeopleAsync(db, ["a"], default);
        var context = new Microsoft.AspNetCore.Http.DefaultHttpContext { User = new(new ClaimsIdentity([new(ClaimTypes.NameIdentifier, "a")])) };
        await SavedSetEndpoints.ListAsync(context, db, "r1", default);
        var before = commands.Sent.Count;
        var alerts = hub.Services.GetRequiredService<HubAlerts>();
        await alerts.AfterFailureAsync("10.0.0.1");
        await alerts.AfterSignInAsync(new HubUserSession { UserId = "a", IpAddress = "10.0.0.1" }, "A", administrator: true);
        Assert.Equal(before + 3, commands.Sent.Count);
    }

    [Fact]
    public async Task TheScheduledReportsCanBeReadAndMadeWithSql()
    {
        var commands = new NoServer();
        var options = new DbContextOptionsBuilder<HubIdentityDb>().UseSqlServer("Server=none;Database=none")
            .AddInterceptors(commands, new NoConnection()).Options;
        await using var hub = Hub(options, services =>
        {
            services.RemoveAll<ICrystalReportCatalog>();
            services.AddSingleton<ICrystalReportCatalog, ScheduleTests.ScriptedReports>();
        });
        using var client = hub.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost") });
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/schedules")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/schedules/new")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/schedules/runs/{Guid.NewGuid()}/file")).StatusCode);

        // The runner reports a query that can't be written as a failed check and goes on, so look at what it asked.
        await hub.Services.GetRequiredService<ScheduleRunner>().CheckAsync(default);
        foreach (var asked in new[] { "[NextRunAt] <= @", "[NotBefore] <= @", "[DueAt] < @" })
            Assert.Contains(commands.Sent, sql => sql.Contains(asked, StringComparison.Ordinal));
        await using var db = new HubIdentityDb(options);
        await ReportAccess.FindForAsync("a", "daily", hub.Services.GetRequiredService<ICrystalReportCatalog>(), db, DateTimeOffset.UtcNow, default);
        Assert.Contains(commands.Sent, sql => sql.Contains("[LockoutEnd]", StringComparison.Ordinal));
    }

    private static WebApplicationFactory<Program> Hub(DbContextOptions<HubIdentityDb> options, Action<IServiceCollection>? configure = null) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseContentRoot(Path.GetFullPath("../../../../server", AppContext.BaseDirectory));
            builder.UseEnvironment("Development");
            builder.ConfigureTestServices(services =>
            {
                services.AddScoped(_ => new HubIdentityDb(options));
                services.AddAuthentication(options => options.DefaultAuthenticateScheme = "Test")
                    .AddScheme<AuthenticationSchemeOptions, Administrator>("Test", _ => { });
                configure?.Invoke(services);
            });
        });

    private sealed class NoConnection : DbConnectionInterceptor
    {
        public override ValueTask<InterceptionResult> ConnectionOpeningAsync(DbConnection connection, ConnectionEventData eventData,
            InterceptionResult result, CancellationToken cancellationToken = default) => new(InterceptionResult.Suppress());
    }

    /// <summary>Answers every query with no rows, or with 0 for a count.</summary>
    private sealed class NoServer : DbCommandInterceptor
    {
        internal ConcurrentQueue<string> Sent { get; } = new();
        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command, CommandEventData eventData,
            InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            // The system check runs on its own timer and is not one of the queries being counted.
            if (!command.CommandText.StartsWith("SELECT TOP(1) [a].[Id]", StringComparison.Ordinal)) Sent.Enqueue(command.CommandText);
            var table = new DataTable();
            if (command.CommandText.StartsWith("SELECT COUNT", StringComparison.Ordinal))
            {
                table.Columns.Add("Value", typeof(int));
                table.Rows.Add(0);
            }
            return new(InterceptionResult<DbDataReader>.SuppressWithResult(table.CreateDataReader()));
        }
        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command, CommandEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default) => new(InterceptionResult<int>.SuppressWithResult(0));
    }

    private sealed class Administrator(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync() => Task.FromResult(AuthenticateResult.Success(
            new AuthenticationTicket(new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, "test-user"), new Claim(ClaimTypes.Role, "Administrator")], Scheme.Name)), Scheme.Name)));
    }
}
