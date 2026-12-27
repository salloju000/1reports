using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

/// <summary>
/// A Hub people sign in to with their real password and cookie (no stand-in authentication), on a clock the test
/// moves. Two accounts: an administrator, and Asha, who is not one.
/// </summary>
internal sealed class SignedInHub : IAsyncDisposable
{
    internal const string Password = "Corrugated-Roll-2026!";
    internal const string Chrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
    internal const string Phone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
    internal static readonly Guid Printing = new("d3a1e0f0-0000-4000-8000-000000000006");
    internal static readonly Guid Quality = new("d3a1e0f0-0000-4000-8000-000000000010");

    internal sealed class Clock : TimeProvider
    {
        private DateTimeOffset now = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => now;
        internal void Advance(TimeSpan time) => now += time;
    }

    internal Clock Time { get; } = new();
    internal WebApplicationFactory<Program> Factory { get; }

    private SignedInHub(Action<IServiceCollection>? configure)
    {
        var database = Guid.NewGuid().ToString();
        Factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseContentRoot(Path.GetFullPath("../../../../server", AppContext.BaseDirectory));
            builder.UseEnvironment("Development");
            builder.ConfigureTestServices(services =>
            {
                services.UseInMemoryHub(database);
                services.AddSingleton<TimeProvider>(Time);
                configure?.Invoke(services);
            });
        });
    }

    internal static async Task<SignedInHub> StartAsync(Action<IServiceCollection>? configure = null)
    {
        var hub = new SignedInHub(configure);
        using var scope = hub.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
        await db.Database.EnsureCreatedAsync();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser>>();
        var roles = scope.ServiceProvider.GetRequiredService<RoleManager<IdentityRole>>();
        await roles.CreateAsync(new IdentityRole("Administrator"));
        foreach (var (id, name) in new[] { ("admin", "Meera Rao"), ("asha", "Asha Patil") })
        {
            var account = new IdentityUser
            {
                Id = id, UserName = id, Email = $"{id}@plant.example", EmailConfirmed = true, LockoutEnabled = true,
            };
            Assert.True((await users.CreateAsync(account, Password)).Succeeded);
            db.UserProfiles.Add(new HubUserProfile { UserId = id, FullName = name, DepartmentId = Printing });
            if (id == "admin") await users.AddToRoleAsync(account, "Administrator");
        }
        await db.SaveChangesAsync();
        return hub;
    }

    /// <summary>One more person, in the Printing department, with the usual password and this role.</summary>
    internal async Task<string> AddAsync(string id, string name, string role)
    {
        using var scope = Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<HubIdentityDb>();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser>>();
        var account = new IdentityUser { Id = id, UserName = id, Email = $"{id}@plant.example", EmailConfirmed = true, LockoutEnabled = true };
        Assert.True((await users.CreateAsync(account, Password)).Succeeded);
        if (role != HubRole.UserKey) Assert.True((await users.AddToRoleAsync(account, HubRole.Name(role))).Succeeded);
        db.UserProfiles.Add(new HubUserProfile { UserId = id, FullName = name, DepartmentId = Printing });
        await db.SaveChangesAsync();
        return id;
    }

    /// <summary>A browser of its own: its cookies are not shared with any other.</summary>
    internal HttpClient Browser(string agent = Chrome)
    {
        var client = Factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false,
        });
        client.DefaultRequestHeaders.Add("User-Agent", agent);
        return client;
    }

    internal async Task<HttpClient> SignInAsync(string user, string agent = Chrome, string password = Password)
    {
        var client = Browser(agent);
        using var response = await TrySignInAsync(client, user, password);
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        // The CSRF token belongs to whoever is signed in, so it is fetched again after signing in.
        await RenewTokenAsync(client);
        return client;
    }

    internal static async Task<HttpResponseMessage> TrySignInAsync(HttpClient client, string user, string password)
    {
        await RenewTokenAsync(client);
        return await client.PostAsJsonAsync("/api/auth/login", new { email = user, password });
    }

    internal static async Task RenewTokenAsync(HttpClient client)
    {
        using var csrf = await client.GetFromJsonAsync<JsonDocument>("/api/auth/csrf");
        client.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        client.DefaultRequestHeaders.Add("X-CSRF-TOKEN", csrf!.RootElement.GetProperty("token").GetString());
    }

    internal static async Task<HttpStatusCode> MeAsync(HttpClient client)
    {
        using var response = await client.GetAsync("/api/auth/me");
        return response.StatusCode;
    }

    internal static async Task<JsonElement> JsonAsync(HttpClient client, string route)
    {
        using var body = await client.GetFromJsonAsync<JsonDocument>(route);
        return body!.RootElement.Clone();
    }

    internal async Task<T> WithDbAsync<T>(Func<HubIdentityDb, Task<T>> read)
    {
        using var scope = Factory.Services.CreateScope();
        return await read(scope.ServiceProvider.GetRequiredService<HubIdentityDb>());
    }

    public ValueTask DisposeAsync() => Factory.DisposeAsync();
}
