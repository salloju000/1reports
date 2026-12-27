using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Xunit;

public sealed class HealthTests
{
    [Fact]
    public async Task ReportsEachPartWithoutSigningInAndTagsResponsesWithARequestId()
    {
        await using var factory = CreateFactory(services => services.UseInMemoryHub());
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost") });

        using var response = await client.GetAsync("/api/health");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("ok", body.RootElement.GetProperty("database").GetString());
        Assert.Contains(body.RootElement.GetProperty("reports").GetString(), new[] { "ok", "starting" });
        Assert.Contains(body.RootElement.GetProperty("status").GetString(), new[] { "ok", "degraded" });
        Assert.False(string.IsNullOrEmpty(response.Headers.GetValues("X-Request-Id").Single()));

        // Every response carries the id, including refusals.
        using var refused = await client.GetAsync("/api/workspace");
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
        Assert.True(refused.Headers.Contains("X-Request-Id"));
    }

    [Fact]
    public async Task SaysTheDatabaseIsUnavailableWithoutSayingWhy()
    {
        await using var factory = CreateFactory(services =>
        {
            services.RemoveAll<DbContextOptions<HubIdentityDb>>();
            services.RemoveAll(typeof(IDbContextOptionsConfiguration<HubIdentityDb>));
            // Nothing listens on port 1: the connection is refused at once.
            services.AddDbContext<HubIdentityDb>(options => options.UseSqlServer(
                "Server=tcp:127.0.0.1,1;Database=Hub;Connect Timeout=2;Encrypt=False"));
        });
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost") });

        using var response = await client.GetAsync("/api/health");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        var text = await response.Content.ReadAsStringAsync();
        using var body = JsonDocument.Parse(text);
        Assert.Equal("unavailable", body.RootElement.GetProperty("status").GetString());
        Assert.Equal("unavailable", body.RootElement.GetProperty("database").GetString());
        Assert.DoesNotContain("127.0.0.1", text);
        Assert.Equal(3, body.RootElement.EnumerateObject().Count());
    }

    private static WebApplicationFactory<Program> CreateFactory(Action<IServiceCollection> configure) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseContentRoot(Path.GetFullPath("../../../../server", AppContext.BaseDirectory));
            builder.UseEnvironment("Development");
            builder.ConfigureTestServices(configure);
        });
}
