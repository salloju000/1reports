using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

/// <summary>What each of the four roles may do, and suspending, restricting and unlocking accounts.</summary>
public sealed class RoleTests
{
    /// <summary>
    /// Written out here on purpose, apart from the policies in the code: a route that is added or changed must be
    /// given its place in this table too.
    /// </summary>
    private static readonly Dictionary<string, string> Needed = new()
    {
        ["GET /api/admin/departments"] = "view",
        ["GET /api/admin/users"] = "view",
        ["GET /api/admin/sessions"] = "view",
        ["GET /api/admin/users/{id}/history"] = "view",
        ["GET /api/admin/audit"] = "view",
        ["GET /api/admin/report-assignments"] = "view",
        ["GET /api/admin/overview"] = "view",
        ["GET /api/admin/security"] = "view",
        ["GET /api/admin/alerts"] = "view",
        ["POST /api/admin/departments"] = "people",
        ["PUT /api/admin/departments/{id:guid}"] = "people",
        ["DELETE /api/admin/departments/{id:guid}"] = "people",
        ["POST /api/admin/users"] = "people",
        ["PUT /api/admin/users/{id}"] = "people",
        ["PUT /api/admin/users/{id}/status"] = "people",
        ["PUT /api/admin/users/{id}/suspension"] = "people",
        ["PUT /api/admin/users/{id}/restriction"] = "people",
        ["POST /api/admin/users/{id}/unlock"] = "people",
        ["POST /api/admin/users/{id}/invitation"] = "people",
        ["POST /api/admin/sessions/{id:guid}/end"] = "people",
        ["POST /api/admin/users/{id}/sessions/end"] = "people",
        ["POST /api/admin/alerts/{id:long}/review"] = "administer",
        ["GET /api/admin/report-databases"] = "administer",
        ["PUT /api/admin/report-databases/{id}"] = "administer",
        ["DELETE /api/admin/report-databases/{id}"] = "administer",
        ["GET /api/admin/report-folders"] = "administer",
        ["POST /api/admin/report-uploads"] = "administer",
        ["POST /api/admin/report-uploads/{token}/publish"] = "administer",
        ["DELETE /api/admin/report-uploads/{token}"] = "administer",
        ["PUT /api/admin/departments/{id:guid}/reports/{reportId}"] = "administer",
        ["DELETE /api/admin/departments/{id:guid}/reports/{reportId}"] = "administer",
        ["POST /api/admin/report-assignments/move"] = "administer",
        ["GET /api/admin/reports/{id}/details"] = "administer",
        ["PUT /api/admin/reports/{id}/title"] = "administer",
        ["PUT /api/admin/organization"] = "administer",
        ["PUT /api/admin/organization/logo"] = "administer",
        ["DELETE /api/admin/organization/logo"] = "administer",
        ["GET /api/admin/diagnostics"] = "administer",
        ["POST /api/admin/diagnostics/databases/{id}"] = "administer",
        ["GET /api/reports/status"] = "administer",
        ["POST /api/sql/check"] = "administer",
    };

    [Fact]
    public async Task EveryAdministrationRouteAnswersOnlyTheRolesThatNeedIt()
    {
        await using var hub = await SignedInHub.StartAsync();
        var routes = hub.Factory.Services.GetServices<EndpointDataSource>().SelectMany(source => source.Endpoints)
            .OfType<RouteEndpoint>().SelectMany(route => route.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods
                .Select(method => $"{method} /{route.RoutePattern.RawText!.Trim('/')}"))
            .Where(route => route.Contains("/api/admin/") || Needed.ContainsKey(route)).Distinct().Order().ToArray();
        Assert.Equal(Needed.Keys.Order(), routes);

        var held = new Dictionary<string, string[]>
        {
            ["administrator"] = ["view", "people", "administer"], ["user-manager"] = ["view", "people"],
            ["auditor"] = ["view"], ["user"] = [],
        };
        using var guest = hub.Browser();
        foreach (var (role, permissions) in held)
        {
            var id = role is "user" ? "asha" : role is "administrator" ? "admin" : await hub.AddAsync(role, role, role);
            using var client = await hub.SignInAsync(id);
            // Without the CSRF token nothing is changed, whoever asks; being refused for the role comes first.
            client.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
            var me = await SignedInHub.JsonAsync(client, "/api/auth/me");
            Assert.Equal(role, me.GetProperty("role").GetString());
            Assert.Equal(permissions, me.GetProperty("permissions").EnumerateArray().Select(item => item.GetString()!));
            foreach (var (route, permission) in Needed)
            {
                var status = await StatusAsync(client, route);
                if (permissions.Contains(permission))
                    Assert.True(status is not (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden), $"{role}: {route} gave {status}");
                else Assert.True(status == HttpStatusCode.Forbidden, $"{role}: {route} gave {status}");
                if (role == "user")
                    Assert.True(await StatusAsync(guest, route) == HttpStatusCode.Unauthorized, $"signed out: {route}");
            }
        }
    }

    private static async Task<HttpStatusCode> StatusAsync(HttpClient client, string route)
    {
        var parts = route.Split(' ');
        var path = parts[1].Replace("{id:guid}", Guid.NewGuid().ToString()).Replace("{id:long}", "1")
            .Replace("{id}", "nobody").Replace("{reportId}", "none").Replace("{token}", "none");
        using var request = new HttpRequestMessage(new HttpMethod(parts[0]), path);
        if (parts[0] is "POST" or "PUT") request.Content = JsonContent.Create(new { });
        using var response = await client.SendAsync(request);
        return response.StatusCode;
    }

    [Fact]
    public async Task AUserManagerLooksAfterUsersButNotAccountsWithARole()
    {
        await using var hub = await SignedInHub.StartAsync();
        await hub.AddAsync("manager", "Neha Shah", "user-manager");
        await hub.AddAsync("audit", "Omkar Jain", "auditor");
        using var manager = await hub.SignInAsync("manager");

        // Someone new, as a User.
        using var added = await manager.PostAsJsonAsync("/api/admin/users", Person("Ravi Kumar", "ravi", "user", create: true));
        Assert.Equal(HttpStatusCode.Created, added.StatusCode);
        using var restricted = await manager.PutAsJsonAsync("/api/admin/users/asha/restriction", new { restricted = true, reason = "On leave" });
        Assert.Equal(HttpStatusCode.OK, restricted.StatusCode);

        // Never with more than that, for themselves or anyone else.
        foreach (var role in new[] { "administrator", "user-manager", "auditor" })
        {
            using var raised = await manager.PostAsJsonAsync("/api/admin/users", Person("New Boss", "boss", role, create: true));
            await RefusedAsync(raised);
            using var promoted = await manager.PutAsJsonAsync("/api/admin/users/asha", Person("Asha Patil", "asha", role));
            await RefusedAsync(promoted);
        }
        using var adminSession = await hub.SignInAsync("admin");
        var session = await hub.WithDbAsync(db => db.UserSessions.Where(row => row.UserId == "admin").Select(row => row.Id).SingleAsync());
        await RefusedAsync(await manager.PostAsync($"/api/admin/sessions/{session}/end", null));
        foreach (var id in new[] { "admin", "audit", "manager" })
        {
            await RefusedAsync(await manager.PutAsJsonAsync($"/api/admin/users/{id}", Person("Changed", id, null)));
            await RefusedAsync(await manager.PutAsJsonAsync($"/api/admin/users/{id}/status", new { active = false }));
            await RefusedAsync(await manager.PutAsJsonAsync($"/api/admin/users/{id}/suspension",
                new { until = hub.Time.GetUtcNow().AddDays(2), reason = "Testing" }));
            await RefusedAsync(await manager.PutAsJsonAsync($"/api/admin/users/{id}/restriction", new { restricted = true, reason = "Testing" }));
            await RefusedAsync(await manager.PostAsync($"/api/admin/users/{id}/unlock", null));
            await RefusedAsync(await manager.PostAsync($"/api/admin/users/{id}/invitation", null));
            // Their own other sessions are theirs to end.
            if (id != "manager") await RefusedAsync(await manager.PostAsync($"/api/admin/users/{id}/sessions/end", null));
        }
        using var own = await manager.PostAsync("/api/admin/users/manager/sessions/end", null);
        Assert.Equal(HttpStatusCode.OK, own.StatusCode);
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(adminSession));

        // Refusals change nothing, so they leave no record of a change either.
        Assert.Equal("Meera Rao", await hub.WithDbAsync(db => db.UserProfiles.Where(row => row.UserId == "admin").Select(row => row.FullName).SingleAsync()));
        Assert.False(await hub.WithDbAsync(db => db.AuditEvents.AnyAsync(row =>
            row.ActorId == "manager" && row.TargetId != "asha" && row.TargetName != "Ravi Kumar" && row.Kind != "signed-in")));
    }

    [Fact]
    public async Task ChangingARoleReplacesTheOldOneSignsThePersonOutAndIsRecorded()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var asha = await hub.SignInAsync("asha");

        foreach (var (role, name) in new[] { ("auditor", "Auditor"), ("user-manager", "User manager"), ("administrator", "Administrator") })
        {
            using var changed = await admin.PutAsJsonAsync("/api/admin/users/asha", Person("Asha Patil", "asha", role));
            Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
            var held = await hub.WithDbAsync(db => (from row in db.UserRoles where row.UserId == "asha"
                join item in db.Roles on row.RoleId equals item.Id select item.Name).ToArrayAsync());
            Assert.Equal([name], held!);
        }
        Assert.Equal(HttpStatusCode.Unauthorized, await SignedInHub.MeAsync(asha));

        using var back = await admin.PutAsJsonAsync("/api/admin/users/asha", Person("Asha Patil", "asha", "user"));
        Assert.Equal("user", (await back.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("role").GetString());
        Assert.Empty(await hub.WithDbAsync(db => db.UserRoles.Where(row => row.UserId == "asha").ToArrayAsync()));
        Assert.Equal(
            ["Role: User → Auditor", "Role: Auditor → User manager", "Role: User manager → Administrator", "Role: Administrator → User"],
            await hub.WithDbAsync(db => db.AuditEvents.Where(row => row.Kind == "role-changed").OrderBy(row => row.Id).Select(row => row.Detail!).ToArrayAsync()));
    }

    [Fact]
    public async Task OtherRolesOpenOnlyTheirDepartmentsReports()
    {
        await using var hub = await SignedInHub.StartAsync();
        await hub.AddAsync("manager", "Neha Shah", "user-manager");
        using var manager = await hub.SignInAsync("manager");
        Assert.Equal(HttpStatusCode.Forbidden, (await manager.GetAsync("/api/reports/status")).StatusCode);
        Assert.False(await hub.WithDbAsync(db => db.DepartmentReports.AnyAsync()));
        // Nothing is assigned to their department, so nothing of the catalog reaches them, by list or by address.
        using var report = await manager.GetAsync("/api/reports/anything");
        Assert.Contains(report.StatusCode, new[] { HttpStatusCode.NotFound, HttpStatusCode.ServiceUnavailable });
    }

    // ── Suspending ───────────────────────────────────────────────────────────

    [Fact]
    public async Task ASuspensionSignsThePersonOutKeepsThemOutAndEndsByItself()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var asha = await hub.SignInAsync("asha");
        var until = hub.Time.GetUtcNow().AddHours(2);

        using var refused = await admin.PutAsJsonAsync("/api/admin/users/asha/suspension", new { until, reason = " " });
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        using var past = await admin.PutAsJsonAsync("/api/admin/users/asha/suspension",
            new { until = hub.Time.GetUtcNow().AddMinutes(-1), reason = "Late" });
        Assert.Equal(HttpStatusCode.BadRequest, past.StatusCode);
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(asha));

        using var suspended = await admin.PutAsJsonAsync("/api/admin/users/asha/suspension", new { until, reason = "Badge  missing" });
        var view = await suspended.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Badge missing", view.GetProperty("suspendedReason").GetString());
        using (var next = await asha.GetAsync("/api/auth/me"))
        {
            Assert.Equal(HttpStatusCode.Unauthorized, next.StatusCode);
            Assert.Equal("suspended", next.Headers.GetValues("X-Hub-Session-Ended").Single());
        }

        // The right password hears why; the wrong one hears what everybody hears.
        using var browser = hub.Browser();
        using (var again = await SignedInHub.TrySignInAsync(browser, "asha", SignedInHub.Password))
        {
            Assert.Equal(HttpStatusCode.Forbidden, again.StatusCode);
            var problem = await again.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("suspended", problem.GetProperty("code").GetString());
            Assert.Equal(until, problem.GetProperty("until").GetDateTimeOffset());
            Assert.DoesNotContain("Badge", problem.ToString());
        }
        using (var wrong = await SignedInHub.TrySignInAsync(browser, "asha", "Not-The-Password-1!"))
            Assert.Equal(HttpStatusCode.Unauthorized, wrong.StatusCode);

        hub.Time.Advance(TimeSpan.FromHours(3));
        using var returned = await hub.SignInAsync("asha");
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(returned));
        var people = await SignedInHub.JsonAsync(admin, "/api/admin/users");
        Assert.Equal(JsonValueKind.Null, people.EnumerateArray().Single(row => row.GetProperty("id").GetString() == "asha")
            .GetProperty("suspendedUntil").ValueKind);
        var kinds = await hub.WithDbAsync(db => db.AuditEvents.Where(row => row.TargetId == "asha").Select(row => row.Kind).ToArrayAsync());
        Assert.Single(kinds, "user-suspended");
    }

    [Fact]
    public async Task ASuspensionCanBeEndedEarly()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var on = await admin.PutAsJsonAsync("/api/admin/users/asha/suspension",
            new { until = hub.Time.GetUtcNow().AddDays(9), reason = "Badge missing" });
        using var off = await admin.PutAsJsonAsync("/api/admin/users/asha/suspension", new { until = (DateTimeOffset?)null });
        Assert.Equal(HttpStatusCode.OK, off.StatusCode);
        using var asha = await hub.SignInAsync("asha");
        Assert.Equal(HttpStatusCode.OK, await SignedInHub.MeAsync(asha));
        Assert.True(await hub.WithDbAsync(db => db.AuditEvents.AnyAsync(row => row.Kind == "suspension-ended")));
    }

    [Fact]
    public async Task NobodyIsLeftWithoutAnAdministratorWhoCanSignIn()
    {
        await using var hub = await SignedInHub.StartAsync();
        await hub.AddAsync("second", "Kiran Desai", "administrator");
        using var admin = await hub.SignInAsync("admin");
        var until = hub.Time.GetUtcNow().AddDays(3);
        using var self = await admin.PutAsJsonAsync("/api/admin/users/admin/suspension", new { until, reason = "Me" });
        Assert.Equal(HttpStatusCode.Conflict, self.StatusCode);
        using var restrictSelf = await admin.PutAsJsonAsync("/api/admin/users/admin/restriction", new { restricted = true, reason = "Me" });
        Assert.Equal(HttpStatusCode.Conflict, restrictSelf.StatusCode);

        using var second = await hub.SignInAsync("second");
        using var other = await admin.PutAsJsonAsync("/api/admin/users/second/suspension", new { until, reason = "Leave" });
        Assert.Equal(HttpStatusCode.OK, other.StatusCode);
        // The one who is left can't be taken away by someone signing in at the end of a suspension either.
        hub.Time.Advance(TimeSpan.FromDays(4));
        using var back = await hub.SignInAsync("second");
        using var now = await hub.SignInAsync("admin");
        using var adminAway = await back.PutAsJsonAsync("/api/admin/users/admin/suspension",
            new { until = hub.Time.GetUtcNow().AddDays(1), reason = "Leave" });
        Assert.Equal(HttpStatusCode.OK, adminAway.StatusCode);
        var status = await hub.WithDbAsync(db => db.UserProfiles.CountAsync(row => row.SuspendedUntil > hub.Time.GetUtcNow()));
        Assert.Equal(1, status);
    }

    // ── Restricting and unlocking ────────────────────────────────────────────

    [Fact]
    public async Task ARestrictedPersonSignsInButRunsNothing()
    {
        await using var hub = await SignedInHub.StartAsync(services =>
            services.AddSingleton<ICrystalReportCatalog>(new RunningCatalog()));
        await hub.WithDbAsync(async db =>
        {
            db.DepartmentReports.Add(new(SignedInHub.Printing, "r1", DateTimeOffset.UtcNow, "admin"));
            return await db.SaveChangesAsync();
        });
        using var admin = await hub.SignInAsync("admin");
        using var asha = await hub.SignInAsync("asha");
        using var on = await admin.PutAsJsonAsync("/api/admin/users/asha/restriction", new { restricted = true, reason = "Printer misuse" });
        Assert.Equal(HttpStatusCode.OK, on.StatusCode);

        var me = await SignedInHub.JsonAsync(asha, "/api/auth/me");
        Assert.True(me.GetProperty("restricted").GetBoolean());
        Assert.DoesNotContain("Printer", me.ToString());
        Assert.Equal(1, (await SignedInHub.JsonAsync(asha, "/api/reports")).GetArrayLength());
        foreach (var format in new[] { "pdf", "xlsx" })
        {
            using var run = await asha.PostAsJsonAsync("/api/reports/r1/render",
                new { version = "v1", values = new { }, interactionId = Guid.NewGuid(), format });
            Assert.Equal(HttpStatusCode.Forbidden, run.StatusCode);
            Assert.Equal("account-restricted", (await run.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("code").GetString());
        }
        Assert.Equal(0, RunningCatalog.Runs);

        using var off = await admin.PutAsJsonAsync("/api/admin/users/asha/restriction", new { restricted = false });
        Assert.Equal(HttpStatusCode.OK, off.StatusCode);
        using var allowed = await asha.PostAsJsonAsync("/api/reports/r1/render",
            new { version = "v1", values = new { }, interactionId = Guid.NewGuid(), format = "xlsx" });
        Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);
        Assert.Equal(1, RunningCatalog.Runs);
        Assert.Equal(["user-restricted", "restriction-removed"], await hub.WithDbAsync(db =>
            db.AuditEvents.Where(row => row.Kind.Contains("restrict")).OrderBy(row => row.Id).Select(row => row.Kind).ToArrayAsync()));
    }

    [Fact]
    public async Task UnlockingLetsSomeoneInAgainButDoesNotActivateAnAccount()
    {
        await using var hub = await SignedInHub.StartAsync();
        using var admin = await hub.SignInAsync("admin");
        using var browser = hub.Browser();
        for (var attempt = 0; attempt < 5; attempt++) (await SignedInHub.TrySignInAsync(browser, "asha", "Wrong-Password-9!")).Dispose();
        using (var locked = await SignedInHub.TrySignInAsync(browser, "asha", SignedInHub.Password))
            Assert.Equal(HttpStatusCode.Unauthorized, locked.StatusCode);
        Assert.True((await SignedInHub.JsonAsync(admin, "/api/admin/users")).EnumerateArray()
            .Single(row => row.GetProperty("id").GetString() == "asha").GetProperty("locked").GetBoolean());

        using var unlocked = await admin.PostAsync("/api/admin/users/asha/unlock", null);
        Assert.False((await unlocked.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("locked").GetBoolean());
        using (await hub.SignInAsync("asha")) { }

        using var off = await admin.PutAsJsonAsync("/api/admin/users/asha/status", new { active = false });
        using var again = await admin.PostAsync("/api/admin/users/asha/unlock", null);
        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        Assert.Equal(1, await hub.WithDbAsync(db => db.AuditEvents.CountAsync(row => row.Kind == "user-unlocked")));
    }

    private static object Person(string fullName, string userName, string? role, bool create = false) => create
        ? new { fullName, userName, email = $"{userName}@plant.example", departmentId = SignedInHub.Printing, role, access = "invite" }
        : new { fullName, userName, email = $"{userName}@plant.example", departmentId = SignedInHub.Printing, role };

    private static async Task RefusedAsync(HttpResponseMessage response)
    {
        using (response)
        {
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            Assert.Equal("administrator-only", (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("code").GetString());
        }
    }

    private sealed class RunningCatalog : ICrystalReportCatalog
    {
        internal static int Runs;
        public CrystalEntry[] Entries { get; } = [new("r1", "Slitting plan", "Production", "v1", [], "", "", [], DateTime.UtcNow, "", "", [])];
        public bool Ready => true;
        public Microsoft.AspNetCore.Http.IResult OperatorStatus() => Microsoft.AspNetCore.Http.Results.Ok();
        public CrystalRoot[] Roots() => [];
        public CrystalBinding[] Bind(CrystalDataSource[] sources) => [];
        public void Rescan() { }
        public Task<CrystalInspection> InspectAsync(byte[] file, CancellationToken cancellation) => throw new NotSupportedException();
        public Task<Microsoft.AspNetCore.Http.IResult?> VerifyAsync(byte[] file, CrystalBinding connection,
            StoredCredential credential, string subject, CancellationToken cancellation) => throw new NotSupportedException();
        public Task<Microsoft.AspNetCore.Http.IResult> RenderAsync(CrystalEntry entry, CrystalRequest request, string subject,
            CancellationToken cancellation, Func<RenderStep, Task>? onStep = null)
        {
            Interlocked.Increment(ref Runs);
            return Task.FromResult(Microsoft.AspNetCore.Http.Results.Ok());
        }
        public Task<string[]> NeedsSetupAsync(CrystalBinding[] connections, CancellationToken cancellation) => Task.FromResult(Array.Empty<string>());
    }
}
