using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

public sealed class AuditTests
{
    private static async Task<JsonElement[]> EventsAsync(HttpClient admin, string query = "") =>
        (await SignedInHub.JsonAsync(admin, "/api/admin/audit" + query)).GetProperty("events").EnumerateArray().ToArray();

    private static string? Text(JsonElement row, string name) => row.GetProperty(name).GetString();

    [Fact]
    public async Task EveryPeopleActionLeavesOneRecordOfWhoDidWhatToWhom()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");

        async Task<JsonElement> After(Task<HttpResponseMessage> action, string kind)
        {
            var before = await hub.WithDbAsync(db => db.AuditEvents.CountAsync());
            using var response = await action;
            Assert.True(response.IsSuccessStatusCode, $"{kind}: {response.StatusCode}");
            Assert.Equal(before + 1, await hub.WithDbAsync(db => db.AuditEvents.CountAsync()));
            var row = (await EventsAsync(admin))[0];
            Assert.Equal(kind, Text(row, "kind"));
            Assert.Equal("Meera Rao", Text(row, "actorName"));
            return row;
        }

        var created = await After(admin.PostAsJsonAsync("/api/admin/users", new
        {
            fullName = "Ravi Kumar", userName = "ravi", email = "ravi@plant.example", departmentId = SignedInHub.Printing,
            access = "password", password = SignedInHub.Password,
        }), "user-created");
        Assert.Equal("Ravi Kumar", Text(created, "targetName"));
        Assert.Equal("User; Printing; password set by the administrator", Text(created, "detail"));

        var updated = await After(admin.PutAsJsonAsync("/api/admin/users/asha", new
        {
            fullName = "Asha Patil", userName = "asha", email = "asha.patil@plant.example", departmentId = SignedInHub.Quality,
        }), "user-updated");
        Assert.Equal("Email: asha@plant.example → asha.patil@plant.example; Department: Printing → Quality Assurance",
            Text(updated, "detail"));

        var role = await After(admin.PutAsJsonAsync("/api/admin/users/asha", new
        {
            fullName = "Asha Patil", userName = "asha", email = "asha.patil@plant.example", departmentId = SignedInHub.Quality,
            role = "administrator",
        }), "role-changed");
        Assert.Equal("Role: User → Administrator", Text(role, "detail"));

        await After(admin.PutAsJsonAsync("/api/admin/users/asha/status", new { active = false }), "user-deactivated");
        await After(admin.PutAsJsonAsync("/api/admin/users/asha/status", new { active = true }), "user-activated");
        var department = await After(admin.PostAsJsonAsync("/api/admin/departments", new { name = "Research" }), "department-created");
        var id = Text(department, "targetId");
        await After(admin.PutAsJsonAsync($"/api/admin/departments/{id}", new { name = "Research Lab" }), "department-updated");
        await After(admin.DeleteAsync($"/api/admin/departments/{id}"), "department-deleted");
        await After(admin.PutAsJsonAsync("/api/admin/organization", new { name = "SR Packaging" }), "organization-updated");

        // Saving without changing anything is not an event.
        var count = await hub.WithDbAsync(db => db.AuditEvents.CountAsync());
        using var same = await admin.PutAsJsonAsync("/api/admin/organization", new { name = "SR Packaging" });
        Assert.Equal(count, await hub.WithDbAsync(db => db.AuditEvents.CountAsync()));
    }

    [Fact]
    public async Task ReportSetupIsRecordedWithoutTheDatabasePassword()
    {
        const string databasePassword = "Db-Only-Secret-77!";
        var template = Path.GetTempFileName();
        try
        {
            await using var hub = await SignedInHub.StartAsync(services =>
            {
                services.AddSingleton<ICrystalReportCatalog>(new OneReport(template));
                services.AddSingleton<IReportCredentialStore, MemoryStore>();
            });
            using var admin = await hub.SignInAsync("admin");
            var printing = $"/api/admin/departments/{SignedInHub.Printing}/reports/slit-plan";
            foreach (var send in new Func<Task<HttpResponseMessage>>[]
            {
                () => admin.PutAsync(printing, null),
                () => admin.PutAsync(printing, null), // already there: nothing to record
                () => admin.PostAsJsonAsync("/api/admin/report-assignments/move",
                    new { reportId = "slit-plan", from = SignedInHub.Printing, to = SignedInHub.Quality }),
                () => admin.DeleteAsync($"/api/admin/departments/{SignedInHub.Quality}/reports/slit-plan"),
                () => admin.PutAsJsonAsync("/api/admin/reports/slit-plan/title", new { title = "Slitting plan (daily)" }),
                () => admin.PutAsJsonAsync("/api/admin/report-databases/c1", new { login = "reader", password = databasePassword }),
                () => admin.DeleteAsync("/api/admin/report-databases/c1"),
            })
            {
                using var response = await send();
                Assert.True(response.IsSuccessStatusCode, $"{response.RequestMessage!.RequestUri}: {response.StatusCode}");
            }
            var rows = (await EventsAsync(admin, "?group=reports")).Reverse()
                .Select(row => (Text(row, "kind"), Text(row, "targetName"), Text(row, "detail"))).ToArray();
            Assert.Equal(
            [
                ("report-assigned", "Slitting plan", "To Printing"),
                ("report-moved", "Slitting plan", "Printing → Quality Assurance"),
                ("report-unassigned", "Slitting plan", "From Quality Assurance"),
                ("report-renamed", "Slitting plan (daily)", "Title: Slitting plan → Slitting plan (daily)"),
                ("database-login-saved", "Plant", "Login: reader"),
                ("database-login-removed", "Plant", "Login: reader"),
            ], rows);
            Assert.DoesNotContain(databasePassword,
                JsonSerializer.Serialize(await hub.WithDbAsync(db => db.AuditEvents.ToArrayAsync())));
        }
        finally
        {
            File.Delete(template);
        }
    }

    private sealed class MemoryStore : IReportCredentialStore
    {
        private readonly List<SavedCredentialInfo> rows = [];
        public Task<IReadOnlyDictionary<string, StoredCredential>> GetAsync(IEnumerable<string> connectionIds, CancellationToken cancellation) =>
            Task.FromResult<IReadOnlyDictionary<string, StoredCredential>>(new Dictionary<string, StoredCredential>());
        public Task<IReadOnlyList<SavedCredentialInfo>> ListAsync(CancellationToken cancellation) =>
            Task.FromResult<IReadOnlyList<SavedCredentialInfo>>(rows.ToArray());
        public Task SaveAsync(CrystalBinding connection, string login, string password, string updatedBy, CancellationToken cancellation)
        {
            rows.Add(new(connection.Id, "server", "Plant", "provider", login, DateTimeOffset.UtcNow));
            return Task.CompletedTask;
        }
        public Task<bool> DeleteAsync(string connectionId, CancellationToken cancellation) =>
            Task.FromResult(rows.RemoveAll(row => row.ConnectionId == connectionId) > 0);
    }

    private sealed class OneReport(string template) : ICrystalReportCatalog
    {
        public CrystalEntry[] Entries { get; } =
        [
            new("slit-plan", "Slitting plan", "Production", "v1", [], template, "", [], DateTime.UtcNow, "", "",
                [new("c1", "Plant", "saved", null, new CrystalDataSource("server", "Plant", "provider"))]),
        ];
        public bool Ready => true;
        public Microsoft.AspNetCore.Http.IResult OperatorStatus() => throw new NotSupportedException();
        public CrystalRoot[] Roots() => [];
        public CrystalBinding[] Bind(CrystalDataSource[] sources) => [];
        public void Rescan() { }
        public Task<CrystalInspection> InspectAsync(byte[] file, CancellationToken cancellation) => throw new NotSupportedException();
        public Task<Microsoft.AspNetCore.Http.IResult?> VerifyAsync(byte[] file, CrystalBinding connection,
            StoredCredential credential, string subject, CancellationToken cancellation) =>
            Task.FromResult<Microsoft.AspNetCore.Http.IResult?>(null);
        public Task<Microsoft.AspNetCore.Http.IResult> RenderAsync(CrystalEntry entry, CrystalRequest request, string subject,
            CancellationToken cancellation, Func<RenderStep, Task>? onStep = null) => throw new NotSupportedException();
        public Task<string[]> NeedsSetupAsync(CrystalBinding[] connections, CancellationToken cancellation) => Task.FromResult(Array.Empty<string>());
    }

    [Fact]
    public async Task SignInsAreRecordedWithTheReasonAndNeverWithWhatWasTyped()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var guest = hub.Browser();
        const string typedInTheWrongBox = "My-Secret-Password-1!";
        using (var unknown = await SignedInHub.TrySignInAsync(guest, typedInTheWrongBox, "anything-at-all")) 
            Assert.Equal(HttpStatusCode.Unauthorized, unknown.StatusCode);
        for (var attempt = 0; attempt < 5; attempt++)
        {
            using var wrong = await SignedInHub.TrySignInAsync(guest, "asha", "Wrong-Password-9!");
            Assert.Equal(HttpStatusCode.Unauthorized, wrong.StatusCode);
        }
        using var locked = await SignedInHub.TrySignInAsync(guest, "asha", SignedInHub.Password);
        Assert.Equal(HttpStatusCode.Unauthorized, locked.StatusCode);

        using var admin = await hub.SignInAsync("admin");
        var rows = await EventsAsync(admin, "?group=sign-in");
        Assert.Equal("signed-in", Text(rows[0], "kind"));
        Assert.StartsWith("locked after too many wrong passwords", Text(rows[1], "detail"));
        Assert.StartsWith("wrong password", Text(rows[3], "detail"));
        Assert.Null(Text(rows[3], "actorName"));
        Assert.Equal("Unknown account", Text(rows[^1], "targetName"));

        var history = await SignedInHub.JsonAsync(admin, "/api/admin/users/asha/history");
        Assert.Equal(6, history.GetProperty("failures").GetArrayLength());
        Assert.Equal(0, history.GetProperty("sessions").GetArrayLength());

        var everything = JsonSerializer.Serialize(await hub.WithDbAsync(db => db.AuditEvents.ToArrayAsync()));
        foreach (var secret in new[] { typedInTheWrongBox, "Wrong-Password-9!", SignedInHub.Password, "anything-at-all" })
            Assert.DoesNotContain(secret, everything);
    }

    [Fact]
    public async Task AnswersNeverCarryPasswordsStampsOrTokens()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var asha = await hub.SignInAsync("asha");
        var secrets = await hub.WithDbAsync(db => db.Users.Select(row => new[] { row.PasswordHash!, row.SecurityStamp! }).ToArrayAsync());
        foreach (var route in new[] { "/api/admin/sessions", "/api/admin/audit", "/api/admin/users/asha/history", "/api/admin/users" })
        {
            var text = await admin.GetStringAsync(route);
            foreach (var secret in secrets.SelectMany(row => row)) Assert.DoesNotContain(secret, text);
            foreach (var word in new[] { "passwordHash", "securityStamp", "token", "cookie" })
                Assert.DoesNotContain(word, text, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task TheLogIsReadInPagesAndNarrowedByKindPersonTextAndTime()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        var start = hub.Time.GetUtcNow();
        await hub.WithDbAsync(async db =>
        {
            for (var i = 0; i < 120; i++) db.AuditEvents.Add(new HubAuditEvent
            {
                At = start.AddMinutes(-i), Kind = i % 2 == 0 ? AuditKind.UserUpdated : AuditKind.ReportMoved,
                ActorId = "admin", ActorName = "Meera Rao", TargetId = $"t{i}", TargetName = $"Target {i}",
            });
            return await db.SaveChangesAsync();
        });
        var first = await SignedInHub.JsonAsync(admin, "/api/admin/audit");
        Assert.Equal(121, first.GetProperty("total").GetInt32());
        Assert.True(first.GetProperty("more").GetBoolean());
        var ids = first.GetProperty("events").EnumerateArray().Select(row => row.GetProperty("id").GetInt64()).ToList();
        while (true)
        {
            var next = await SignedInHub.JsonAsync(admin, $"/api/admin/audit?before={ids[^1]}");
            ids.AddRange(next.GetProperty("events").EnumerateArray().Select(row => row.GetProperty("id").GetInt64()));
            if (!next.GetProperty("more").GetBoolean()) break;
        }
        Assert.Equal(121, ids.Distinct().Count());

        Assert.Equal(60, (await SignedInHub.JsonAsync(admin, "/api/admin/audit?group=reports")).GetProperty("total").GetInt32());
        Assert.Single(await EventsAsync(admin, "?person=t7"));
        Assert.Single(await EventsAsync(admin, "?search=Target%20119"));
        var from = Uri.EscapeDataString(start.AddMinutes(-9.5).ToString("O"));
        Assert.Equal(11, (await EventsAsync(admin, $"?from={from}")).Length);
        using var unknown = await admin.GetAsync("/api/admin/audit?group=everything");
        Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);
    }
}
