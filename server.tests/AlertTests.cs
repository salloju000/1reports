using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

/// <summary>What raises an alert, how repeats are counted and reviewed, and what the dashboard and security page say.</summary>
public sealed class AlertTests
{
    [Fact]
    public async Task WrongPasswordsLockTheAccountAndManyFromOneAddressAreNoticed()
    {
        await using var hub = await SignedInHub.StartAsync(FromHeader);
        using var admin = await hub.SignInAsync("admin");
        using var guest = hub.Browser();
        guest.DefaultRequestHeaders.Add(AddressHeader, "10.0.0.66");
        for (var attempt = 0; attempt < 7; attempt++) (await SignedInHub.TrySignInAsync(guest, "asha", "Wrong-Password-9!")).Dispose();
        var locked = Assert.Single(await AlertsAsync(admin));
        Assert.Equal(("account-locked", "asha", "Asha Patil", 1), Key(locked));

        for (var attempt = 0; attempt < 5; attempt++) (await SignedInHub.TrySignInAsync(guest, "nobody", "Wrong-Password-9!")).Dispose();
        var alerts = await AlertsAsync(admin);
        Assert.Equal(2, alerts.Length);
        Assert.Contains(alerts, alert => Key(alert) == ("failures-from-address", "10.0.0.66", "10.0.0.66", 1));

        var security = await SignedInHub.JsonAsync(admin, "/api/admin/security");
        Assert.Equal(12, security.GetProperty("failures").GetProperty("day").GetInt32());
        Assert.Equal("10.0.0.66", security.GetProperty("failures").GetProperty("addresses")[0].GetProperty("address").GetString());
        Assert.Equal("asha", security.GetProperty("locked")[0].GetProperty("userId").GetString());
        Assert.DoesNotContain("Wrong-Password", security.ToString());
    }

    [Fact]
    public async Task AnAdministratorSomewhereNewIsNoticedButABrowserUpdateIsNot()
    {
        await using var hub = await SignedInHub.StartAsync(FromHeader);
        // The first sign-in ever has nothing to compare with.
        using var first = await SignInFromAsync(hub, "admin", "10.0.0.1");
        using var updated = await SignInFromAsync(hub, "admin", "10.0.0.1", SignedInHub.Chrome.Replace("Chrome/143", "Chrome/144"));
        Assert.Empty(await AlertsAsync(first));

        using var phone = await SignInFromAsync(hub, "admin", "10.0.0.1", SignedInHub.Phone);
        var alert = Assert.Single(await AlertsAsync(first));
        Assert.Equal(("administrator-new-place", "admin", "Meera Rao", 1), Key(alert));
        Assert.Equal("New device: Safari 18, iPhone, 10.0.0.1", alert.GetProperty("detail").GetString());

        // Again before anyone has looked: the same alert, counted.
        using var elsewhere = await SignInFromAsync(hub, "admin", "10.0.0.2");
        alert = Assert.Single(await AlertsAsync(first));
        Assert.Equal(2, alert.GetProperty("count").GetInt32());
        Assert.StartsWith("New address", alert.GetProperty("detail").GetString());

        // Someone who isn't an administrator may move about.
        using var asha = await SignInFromAsync(hub, "asha", "10.0.0.8");
        using var ashaPhone = await SignInFromAsync(hub, "asha", "10.0.0.9", SignedInHub.Phone);
        Assert.Single(await AlertsAsync(first));
    }

    [Fact]
    public async Task OnePersonOnThreeAddressesAtOnceIsNoticedAndListed()
    {
        await using var hub = await SignedInHub.StartAsync(FromHeader);
        using var admin = await SignInFromAsync(hub, "admin", "10.0.0.1");
        using var a = await SignInFromAsync(hub, "asha", "10.0.1.1");
        using var b = await SignInFromAsync(hub, "asha", "10.0.1.2");
        Assert.Empty(await AlertsAsync(admin));
        using var c = await SignInFromAsync(hub, "asha", "10.0.1.3");
        Assert.Equal(("many-addresses", "asha", "Asha Patil", 1), Key(Assert.Single(await AlertsAsync(admin))));
        var unusual = (await SignedInHub.JsonAsync(admin, "/api/admin/security")).GetProperty("unusual");
        Assert.Equal(3, unusual.GetArrayLength());
        Assert.All(unusual.EnumerateArray(), row => Assert.Equal(3, row.GetProperty("addresses").GetInt32()));
    }

    [Fact]
    public async Task ReviewingClosesAnAlertAndTheNextTimeIsANewOne()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        var alerts = hub.Factory.Services.GetRequiredService<HubAlerts>();
        await alerts.RaiseAsync("role-granted", "asha", "Asha Patil", "Auditor, given by Meera Rao");
        await alerts.RaiseAsync("role-granted", "asha", "Asha Patil", "User manager, given by Meera Rao");
        var alert = Assert.Single(await AlertsAsync(admin));
        Assert.Equal(2, alert.GetProperty("count").GetInt32());
        var id = alert.GetProperty("id").GetInt64();

        using (var unsigned = hub.Browser())
            Assert.Equal(HttpStatusCode.Unauthorized, (await unsigned.PostAsync($"/api/admin/alerts/{id}/review", null)).StatusCode);
        using var reviewed = await admin.PostAsync($"/api/admin/alerts/{id}/review", null);
        Assert.Equal("Meera Rao", (await reviewed.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("reviewedByName").GetString());
        using var twice = await admin.PostAsync($"/api/admin/alerts/{id}/review", null);
        Assert.Equal(HttpStatusCode.OK, twice.StatusCode);
        Assert.Empty(await AlertsAsync(admin));
        Assert.Equal(1, await hub.WithDbAsync(db => db.AuditEvents.CountAsync(row => row.Kind == "alert-reviewed")));

        await alerts.RaiseAsync("role-granted", "asha", "Asha Patil", "Administrator, given by Meera Rao");
        Assert.Equal(1, Assert.Single(await AlertsAsync(admin)).GetProperty("count").GetInt32());
        Assert.Single((await SignedInHub.JsonAsync(admin, "/api/admin/security")).GetProperty("reviewed").EnumerateArray());
    }

    [Fact]
    public async Task GivingAnAdministrationRoleIsNoticed()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        object Asha(string role) => new
        {
            fullName = "Asha Patil", userName = "asha", email = "asha@plant.example", departmentId = SignedInHub.Printing, role,
        };
        using var raised = await admin.PutAsJsonAsync("/api/admin/users/asha", Asha("administrator"));
        var alert = Assert.Single(await AlertsAsync(admin));
        Assert.Equal("Administrator, given by Meera Rao", alert.GetProperty("detail").GetString());
        // Taking it away again, or saving without changing it, is not.
        using var lowered = await admin.PutAsJsonAsync("/api/admin/users/asha", Asha("user"));
        using var saved = await admin.PutAsJsonAsync("/api/admin/users/asha", Asha("user"));
        Assert.Equal(1, Assert.Single(await AlertsAsync(admin)).GetProperty("count").GetInt32());
    }

    [Fact]
    public async Task ReportsThatStayUnavailableRaiseOneAlertForEachOutage()
    {
        await using var hub = await SignedInHub.StartAsync();
        var catalog = new SwitchCatalog();
        var services = hub.Factory.Services;
        using var monitor = new SystemMonitor(services.GetRequiredService<IServiceScopeFactory>(), catalog,
            services.GetRequiredService<HubAlerts>(), hub.Time, NullLogger<SystemMonitor>.Instance);
        async Task<int> CountAsync() => await hub.WithDbAsync(db =>
            db.Alerts.Where(row => row.Kind == "reports-unavailable").SumAsync(row => row.Count));
        async Task PassAsync(int minutes)
        {
            for (var minute = 0; minute < minutes; minute++)
            {
                await monitor.CheckAsync(default);
                hub.Time.Advance(TimeSpan.FromMinutes(1));
            }
        }

        await PassAsync(3); // Still starting up.
        Assert.Equal(0, await CountAsync());
        Assert.False(monitor.Last!.Reports);
        Assert.True(monitor.Last.Database);
        await PassAsync(10);
        Assert.Equal(1, await CountAsync());
        catalog.Ready = true;
        await PassAsync(2);
        catalog.Ready = false;
        await PassAsync(10);
        Assert.Equal(2, await CountAsync());
    }

    [Fact]
    public async Task ReadingManyReportsAfterARestartIsNotAnOutageUnlessItStops()
    {
        await using var hub = await SignedInHub.StartAsync();
        var catalog = new SwitchCatalog();
        var services = hub.Factory.Services;
        using var monitor = new SystemMonitor(services.GetRequiredService<IServiceScopeFactory>(), catalog,
            services.GetRequiredService<HubAlerts>(), hub.Time, NullLogger<SystemMonitor>.Instance);
        async Task<int> CountAsync() => await hub.WithDbAsync(db =>
            db.Alerts.Where(row => row.Kind == "reports-unavailable").SumAsync(row => row.Count));

        // 139 reports take about five minutes: longer than an outage may last, but it is getting somewhere.
        for (var minute = 0; minute < 8; minute++)
        {
            catalog.Reading = new(minute * 17, 139);
            await monitor.CheckAsync(default);
            hub.Time.Advance(TimeSpan.FromMinutes(1));
        }
        Assert.Equal(0, await CountAsync());
        // One that no longer moves is an outage like any other.
        for (var minute = 0; minute < 5; minute++)
        {
            await monitor.CheckAsync(default);
            hub.Time.Advance(TimeSpan.FromMinutes(1));
        }
        Assert.Equal(1, await CountAsync());
    }

    [Fact]
    public async Task TheDashboardCountsPeopleAndSignInsInTheViewersDays()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        await hub.WithDbAsync(async db =>
        {
            var now = hub.Time.GetUtcNow();
            // Meera has always been here; Asha joined 3 days ago; two more accounts, one deactivated.
            (await db.UserProfiles.SingleAsync(row => row.UserId == "asha")).CreatedAt = now.AddDays(-3);
            db.Users.Add(new() { Id = "gone", UserName = "gone", NormalizedUserName = "GONE", LockoutEnd = DateTimeOffset.MaxValue });
            db.Users.Add(new() { Id = "quiet", UserName = "quiet", NormalizedUserName = "QUIET", PasswordHash = "x" });
            // Last seen running a report 40 days ago: inactive.
            db.ReportEvents.Add(new("quiet", "r1", Guid.NewGuid(), "run-completed", now.AddDays(-40)));
            db.ReportEvents.Add(new("asha", "r1", Guid.NewGuid(), "run-completed", now.AddHours(-2)));
            db.ReportEvents.Add(new("asha", "r1", Guid.NewGuid(), "run-failed", now.AddHours(-1)));
            return await db.SaveChangesAsync();
        });
        const int india = 330;
        var overview = await SignedInHub.JsonAsync(admin, $"/api/admin/overview?days=7&offset={india}");
        var people = overview.GetProperty("people");
        int Count(string name) => people.GetProperty(name).GetInt32();
        Assert.Equal((4, 2, 1, 1, 1, 1), (Count("total"), Count("active"), Count("inactive"), Count("added"), Count("signedIn"), Count("deactivated")));
        var days = overview.GetProperty("series").EnumerateArray().ToArray();
        Assert.Equal(7, days.Length);
        Assert.Equal(DateOnly.FromDateTime(hub.Time.GetUtcNow().AddMinutes(india).DateTime).ToString("yyyy-MM-dd"),
            days[^1].GetProperty("date").GetString());
        Assert.Equal((1, 1, 0, 4), (days[^1].GetProperty("signIns").GetInt32(), days[^1].GetProperty("people").GetInt32(),
            days[^1].GetProperty("failed").GetInt32(), days[^1].GetProperty("total").GetInt32()));
        Assert.Equal(3, days[0].GetProperty("total").GetInt32());
        var runs = overview.GetProperty("health").GetProperty("runs");
        Assert.Equal((1, 1), (runs.GetProperty("completed").GetInt32(), runs.GetProperty("failed").GetInt32()));

        using var odd = await admin.GetAsync("/api/admin/overview?days=5000");
        Assert.Equal(HttpStatusCode.BadRequest, odd.StatusCode);
        var text = overview.ToString() + await SignedInHub.JsonAsync(admin, "/api/admin/security");
        foreach (var secret in new[] { "passwordHash", "securityStamp", "concurrencyStamp", SignedInHub.Password })
            Assert.DoesNotContain(secret, text, StringComparison.OrdinalIgnoreCase);
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    private const string AddressHeader = "X-Test-Address";

    /// <summary>The test server has no addresses; this gives each browser the one in its header.</summary>
    private static void FromHeader(IServiceCollection services) =>
        services.AddSingleton<Microsoft.AspNetCore.Hosting.IStartupFilter>(new AddressFilter());

    private sealed class AddressFilter : Microsoft.AspNetCore.Hosting.IStartupFilter
    {
        public Action<Microsoft.AspNetCore.Builder.IApplicationBuilder> Configure(
            Action<Microsoft.AspNetCore.Builder.IApplicationBuilder> next) => app =>
        {
            app.Use(async (Microsoft.AspNetCore.Http.HttpContext context, Microsoft.AspNetCore.Http.RequestDelegate rest) =>
            {
                if (IPAddress.TryParse(context.Request.Headers[AddressHeader], out var address)) context.Connection.RemoteIpAddress = address;
                await rest(context);
            });
            next(app);
        };
    }

    private static async Task<HttpClient> SignInFromAsync(SignedInHub hub, string user, string address, string agent = SignedInHub.Chrome)
    {
        hub.Time.Advance(TimeSpan.FromSeconds(1));
        var client = hub.Browser(agent);
        client.DefaultRequestHeaders.Add(AddressHeader, address);
        using var response = await SignedInHub.TrySignInAsync(client, user, SignedInHub.Password);
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        await SignedInHub.RenewTokenAsync(client);
        return client;
    }

    private static async Task<JsonElement[]> AlertsAsync(HttpClient client)
    {
        var body = await SignedInHub.JsonAsync(client, "/api/admin/alerts");
        var alerts = body.GetProperty("alerts").EnumerateArray().ToArray();
        Assert.Equal(alerts.Length, body.GetProperty("waiting").GetInt32());
        return alerts;
    }

    private static (string, string, string, int) Key(JsonElement alert) => (alert.GetProperty("kind").GetString()!,
        alert.GetProperty("subject").GetString()!, alert.GetProperty("subjectName").GetString()!, alert.GetProperty("count").GetInt32());

    private sealed class SwitchCatalog : ICrystalReportCatalog
    {
        public CrystalEntry[] Entries => [];
        public bool Ready { get; set; }
        public CrystalProgress? Reading { get; set; }
        public Microsoft.AspNetCore.Http.IResult OperatorStatus() => throw new NotSupportedException();
        public CrystalRoot[] Roots() => [];
        public CrystalBinding[] Bind(CrystalDataSource[] sources) => [];
        public void Rescan() { }
        public Task<CrystalInspection> InspectAsync(byte[] file, CancellationToken cancellation) => throw new NotSupportedException();
        public Task<Microsoft.AspNetCore.Http.IResult?> VerifyAsync(byte[] file, CrystalBinding connection,
            StoredCredential credential, string subject, CancellationToken cancellation) => throw new NotSupportedException();
        public Task<Microsoft.AspNetCore.Http.IResult> RenderAsync(CrystalEntry entry, CrystalRequest request, string subject,
            CancellationToken cancellation, Func<RenderStep, Task>? onStep = null) => throw new NotSupportedException();
        public Task<string[]> NeedsSetupAsync(CrystalBinding[] connections, CancellationToken cancellation) => Task.FromResult(Array.Empty<string>());
    }
}
