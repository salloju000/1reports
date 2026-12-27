using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Xunit;

public sealed class SessionTests
{
    private static async Task<JsonElement[]> SessionsAsync(HttpClient admin, string user) =>
        (await SignedInHub.JsonAsync(admin, "/api/admin/sessions")).GetProperty("sessions").EnumerateArray()
            .Where(row => row.GetProperty("userId").GetString() == user).ToArray();

    private static string Text(JsonElement row, string name) => row.GetProperty(name).GetString()!;

    private static string? Reason(HttpResponseMessage response) =>
        response.Headers.TryGetValues(HubSessions.EndedHeader, out var values) ? values.Single() : null;

    [Fact]
    public async Task AdministratorsSeeWhoIsSignedInAndEndOneSessionWithoutTouchingTheOther()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var desk = await hub.SignInAsync("asha");
        using var phone = await hub.SignInAsync("asha", SignedInHub.Phone);

        var list = await SignedInHub.JsonAsync(admin, "/api/admin/sessions");
        var person = list.GetProperty("people").EnumerateArray().Single(row => Text(row, "id") == "asha");
        Assert.Equal("Asha Patil", Text(person, "fullName"));
        Assert.Equal("asha@plant.example", Text(person, "email"));
        Assert.False(person.GetProperty("administrator").GetBoolean());
        var sessions = await SessionsAsync(admin, "asha");
        Assert.Equal(2, sessions.Length);
        Assert.All(sessions, row => Assert.Equal("active", Text(row, "status")));
        var onPhone = sessions.Single(row => Text(row, "platform") == "iPhone");
        Assert.Equal("Safari 18", Text(onPhone, "browser"));
        Assert.Equal("Phone", Text(onPhone, "device"));
        Assert.True((await SessionsAsync(admin, "admin")).Single().GetProperty("current").GetBoolean());

        using var ended = await admin.PostAsync($"/api/admin/sessions/{Text(onPhone, "id")}/end", null);
        Assert.Equal(HttpStatusCode.NoContent, ended.StatusCode);

        // Refused on its very next request, and told why; the other browser carries on.
        using var refused = await phone.GetAsync("/api/auth/me");
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
        Assert.Equal("administrator", Reason(refused));
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(desk));

        var after = (await SessionsAsync(admin, "asha")).Single(row => Text(row, "platform") == "iPhone");
        Assert.Equal("ended", Text(after, "status"));
        Assert.Equal("Meera Rao", Text(after, "endedBy"));

        // Ending it again changes nothing and is not an error.
        using var again = await admin.PostAsync($"/api/admin/sessions/{Text(onPhone, "id")}/end", null);
        Assert.Equal(HttpStatusCode.NoContent, again.StatusCode);
        Assert.Equal(1, await hub.WithDbAsync(db => db.AuditEvents.CountAsync(row => row.Kind == AuditKind.SessionEnded)));
    }

    [Fact]
    public async Task EndingAllOfAPersonsSessionsRefusesEveryBrowserAndTheyCanSignInAgain()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var desk = await hub.SignInAsync("asha");
        using var phone = await hub.SignInAsync("asha", SignedInHub.Phone);

        using var ended = await admin.PostAsync("/api/admin/users/asha/sessions/end", null);
        using var body = await ended.Content.ReadFromJsonAsync<JsonDocument>();
        Assert.Equal(2, body!.RootElement.GetProperty("ended").GetInt32());
        Assert.Equal(HttpStatusCode.Unauthorized, await SignedInHub.MeAsync(desk));
        Assert.Equal(HttpStatusCode.Unauthorized, await SignedInHub.MeAsync(phone));
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(admin));

        using var back = await hub.SignInAsync("asha");
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(back));
    }

    [Fact]
    public async Task AnAdministratorKeepsTheSessionTheyAreUsing()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var other = await hub.SignInAsync("admin", SignedInHub.Phone);
        var current = (await SessionsAsync(admin, "admin")).Single(row => row.GetProperty("current").GetBoolean());

        using var refused = await admin.PostAsync($"/api/admin/sessions/{Text(current, "id")}/end", null);
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        using var all = await admin.PostAsync("/api/admin/users/admin/sessions/end", null);
        Assert.Equal(HttpStatusCode.OK, all.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, await SignedInHub.MeAsync(other));
        // Still in, also after the account is next checked.
        hub.Time.Advance(TimeSpan.FromMinutes(5));
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(admin));
    }

    [Fact]
    public async Task ASessionOutlivesTheAccountChecksButNotItsEightHours()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var asha = await hub.SignInAsync("asha");
        // Each check past the first minute rebuilds the cookie's claims; the session must survive that.
        for (var i = 0; i < 4; i++)
        {
            hub.Time.Advance(TimeSpan.FromMinutes(2));
            Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(asha));
        }
        using var admin = await hub.SignInAsync("admin");
        Assert.Equal("active", Text((await SessionsAsync(admin, "asha")).Single(), "status"));

        hub.Time.Advance(TimeSpan.FromHours(7) + TimeSpan.FromMinutes(53));
        Assert.Equal(HttpStatusCode.Unauthorized, await SignedInHub.MeAsync(asha));
        using var later = await hub.SignInAsync("admin");
        var expired = (await SessionsAsync(later, "asha")).Single();
        Assert.Equal("expired", Text(expired, "status"));
        Assert.Equal(expired.GetProperty("expiresAt").GetDateTimeOffset(), expired.GetProperty("endedAt").GetDateTimeOffset());
    }

    [Fact]
    public async Task BackgroundChecksKeepASessionOpenButDoNotCountAsUse()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var asha = await hub.SignInAsync("asha");
        for (var minute = 0; minute < 16; minute++)
        {
            hub.Time.Advance(TimeSpan.FromMinutes(1));
            using var request = new HttpRequestMessage(HttpMethod.Get, "/api/auth/me");
            request.Headers.Add(HubSessions.IdleHeader, "1");
            using var response = await asha.SendAsync(request);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }
        Assert.Equal("idle", Text((await SessionsAsync(admin, "asha")).Single(), "status"));
        // The times are saved too, for a list read after a restart.
        var saved = await hub.WithDbAsync(db => db.UserSessions.SingleAsync(row => row.UserId == "asha"));
        Assert.True(saved.LastSeenAt - saved.LastActiveAt >= TimeSpan.FromMinutes(14));

        // Idle is only a label: using the app makes them active again.
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(asha));
        Assert.Equal("active", Text((await SessionsAsync(admin, "asha")).Single(), "status"));
    }

    [Fact]
    public async Task ChangingThePasswordEndsTheOtherSessionsAndKeepsThisOne()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var desk = await hub.SignInAsync("asha");
        using var phone = await hub.SignInAsync("asha", SignedInHub.Phone);
        using var changed = await desk.PostAsJsonAsync("/api/account/password",
            new { currentPassword = SignedInHub.Password, newPassword = "Another-Roll-2027!" });
        Assert.Equal(HttpStatusCode.NoContent, changed.StatusCode);

        using var refused = await phone.GetAsync("/api/auth/me");
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
        Assert.Equal("password-changed", Reason(refused));
        hub.Time.Advance(TimeSpan.FromMinutes(5));
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(desk));
    }

    [Fact]
    public async Task ACopiedCookieIsNoUseAfterSigningOut()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var asha = hub.Browser();
        using var signedIn = await SignedInHub.TrySignInAsync(asha, "asha", SignedInHub.Password);
        var cookie = signedIn.Headers.GetValues("Set-Cookie").Single(value => value.StartsWith("__Host-EfiHub=")).Split(';')[0];
        using var thief = hub.Factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"), HandleCookies = false,
        });
        thief.DefaultRequestHeaders.Add("Cookie", cookie);
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(thief));

        await SignedInHub.RenewTokenAsync(asha);
        using var signedOut = await asha.PostAsync("/api/auth/logout", null);
        Assert.Equal(HttpStatusCode.NoContent, signedOut.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, await SignedInHub.MeAsync(thief));
    }

    [Theory]
    [InlineData("deactivate", "deactivated")]
    [InlineData("rename", "account-changed")]
    [InlineData("promote", "account-changed")]
    public async Task ChangingAnAccountEndsItsSessionsAtOnce(string change, string reason)
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var asha = await hub.SignInAsync("asha");
        using var response = change == "deactivate"
            ? await admin.PutAsJsonAsync("/api/admin/users/asha/status", new { active = false })
            : await admin.PutAsJsonAsync("/api/admin/users/asha", new
            {
                fullName = "Asha Patil", userName = change == "rename" ? "asha.p" : "asha", email = "asha@plant.example",
                departmentId = SignedInHub.Printing, role = change == "promote" ? "administrator" : "user",
            });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var refused = await asha.GetAsync("/api/workspace");
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
        Assert.Equal(reason, Reason(refused));
    }

    [Fact]
    public async Task EditingOnlyANameKeepsThePersonSignedIn()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var asha = await hub.SignInAsync("asha");
        using var response = await admin.PutAsJsonAsync("/api/admin/users/asha", new
        {
            fullName = "Asha P. Patil", userName = "asha", email = "asha@plant.example", departmentId = SignedInHub.Quality,
        });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        hub.Time.Advance(TimeSpan.FromMinutes(2));
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(asha));
    }

    [Fact]
    public async Task ASessionEndedInAnotherProcessIsNoticedWithinHalfAMinute()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var asha = await hub.SignInAsync("asha");
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(asha));
        await hub.WithDbAsync(async db =>
        {
            var row = await db.UserSessions.SingleAsync();
            (row.EndedAt, row.EndReason) = (hub.Time.GetUtcNow(), SessionEnd.Administrator);
            return await db.SaveChangesAsync();
        });
        hub.Time.Advance(TimeSpan.FromSeconds(31));
        Assert.Equal(HttpStatusCode.Unauthorized, await SignedInHub.MeAsync(asha));
    }

    [Fact]
    public async Task ACookieWithoutASessionRecordIsRefused()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var asha = await hub.SignInAsync("asha");
        // The same encrypted cookie, but the server has no such session (or never recorded one).
        await using var elsewhere = await SignedInHub.StartAsync();
        using var client = elsewhere.Factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"), HandleCookies = false,
        });
        client.DefaultRequestHeaders.Add("Cookie", await CookieAsync(hub));
        Assert.Equal(HttpStatusCode.Unauthorized, await SignedInHub.MeAsync(client));
    }

    [Fact]
    public async Task ACookieFromBeforeSessionsWereRecordedIsRefused()
    {
        await using var hub = await SignedInHub.StartAsync();
        var cookie = (await CookieAsync(hub)).Split('=', 2);
        var format = hub.Factory.Services.GetRequiredService<IOptionsMonitor<CookieAuthenticationOptions>>()
            .Get(IdentityConstants.ApplicationScheme).TicketDataFormat;
        var ticket = format.Unprotect(cookie[1])!;
        Assert.True(ticket.Properties.Items.Remove(HubSessions.TicketKey));
        using var client = hub.Factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"), HandleCookies = false,
        });
        client.DefaultRequestHeaders.Add("Cookie", $"{cookie[0]}={format.Protect(ticket)}");
        Assert.Equal(HttpStatusCode.Unauthorized, await SignedInHub.MeAsync(client));
    }

    [Fact]
    public async Task ADatabaseOutageSignsNobodyOutAndTheHealthCheckStillAnswers()
    {
        await using var hub = await SignedInHub.StartAsync();
        var cookie = await CookieAsync(hub);
        await using var down = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseContentRoot(Path.GetFullPath("../../../../server", AppContext.BaseDirectory));
            builder.UseEnvironment("Development");
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<DbContextOptions<HubIdentityDb>>();
                services.RemoveAll(typeof(IDbContextOptionsConfiguration<HubIdentityDb>));
                services.AddDbContext<HubIdentityDb>(options => options.UseSqlServer(
                    "Server=tcp:127.0.0.1,1;Database=Hub;Connect Timeout=2;Encrypt=False"));
            });
        });
        using var client = down.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"), HandleCookies = false,
        });
        client.DefaultRequestHeaders.Add("Cookie", cookie);
        using var me = await client.GetAsync("/api/auth/me");
        Assert.Equal(HttpStatusCode.InternalServerError, me.StatusCode);
        Assert.False(me.Headers.Contains("Set-Cookie"));
        using var health = await client.GetAsync("/api/health");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, health.StatusCode);
    }

    private static async Task<string> CookieAsync(SignedInHub hub)
    {
        using var client = hub.Browser();
        using var response = await SignedInHub.TrySignInAsync(client, "asha", SignedInHub.Password);
        return response.Headers.GetValues("Set-Cookie").Single(value => value.StartsWith("__Host-EfiHub=")).Split(';')[0];
    }

    /// <summary>Every administration route there is, including any added later.</summary>
    [Fact]
    public async Task EveryAdministrationRouteRefusesPeopleWhoAreNotAdministrators()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var asha = await hub.SignInAsync("asha");
        using var guest = hub.Browser();
        var routes = hub.Factory.Services.GetServices<EndpointDataSource>().SelectMany(source => source.Endpoints)
            .OfType<RouteEndpoint>().Where(route => route.RoutePattern.RawText!.StartsWith("/api/admin", StringComparison.Ordinal))
            .Select(route => (Method: route.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Single(),
                Path: string.Join('/', route.RoutePattern.RawText!.Split('/')
                    .Select(part => part.StartsWith('{') ? part.Contains("guid") ? Guid.NewGuid().ToString() : part.Contains("long") ? "1" : "x" : part))))
            .Distinct().ToArray();
        Assert.True(routes.Length >= 25, $"Only {routes.Length} routes found.");
        foreach (var (method, path) in routes)
        {
            using var refused = await guest.SendAsync(new HttpRequestMessage(new HttpMethod(method), path));
            Assert.True(refused.StatusCode == HttpStatusCode.Unauthorized, $"{method} {path} signed out: {refused.StatusCode}");
            using var forbidden = await asha.SendAsync(new HttpRequestMessage(new HttpMethod(method), path));
            Assert.True(forbidden.StatusCode == HttpStatusCode.Forbidden, $"{method} {path} as a user: {forbidden.StatusCode}");
        }
    }

    [Theory]
    [InlineData(SignedInHub.Chrome, "Chrome 143, Windows", "Computer")]
    [InlineData(SignedInHub.Phone, "Safari 18, iPhone", "Phone")]
    [InlineData("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0", "Edge 143, Windows", "Computer")]
    [InlineData("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36", "Chrome 143, Android", "Phone")]
    [InlineData("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", "Chrome 143, Android", "Tablet")]
    [InlineData("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0", "Firefox 146, Windows", "Computer")]
    [InlineData("curl/8.9", null, null)]
    [InlineData("", null, null)]
    public void DevicesAreNamedFromTheirUserAgent(string agent, string? summary, string? kind)
    {
        var device = DeviceInfo.Parse(agent);
        Assert.Equal(summary, device.Summary);
        Assert.Equal(kind, device.Kind);
    }
}
