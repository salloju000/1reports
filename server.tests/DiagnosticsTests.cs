using System.Data.Common;
using System.Net;
using System.Reflection;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

/// <summary>What the Diagnostics page is told about each part of 1Reports, working and not.</summary>
public sealed class DiagnosticsTests
{
    private const string Route = "/api/admin/diagnostics";
    private static readonly CrystalBinding Plant = new("plant", "Plant", "saved", null, new("DSN", "Plant", "MSDASQL"));

    [Fact]
    public async Task EverythingWorkingIsSaidOfEachPart()
    {
        await using var hub = await StartAsync();
        using var admin = await hub.SignInAsync("admin");
        await hub.CheckSchedulesAsync();
        var found = await SignedInHub.JsonAsync(admin, Route);
        foreach (var part in new[] { "database", "reports", "engine", "logins", "runs", "schedules", "server" })
            Assert.True(State(found, part) == "working", $"{part}: {found.GetProperty(part)}");
        Assert.Equal(1, found.GetProperty("reports").GetProperty("count").GetInt32());
        Assert.True(found.GetProperty("server").GetProperty("memoryBytes").GetInt64() > 0);
        Assert.StartsWith(".NET 10", found.GetProperty("server").GetProperty("runtime").GetString());
        Assert.NotEmpty(found.GetProperty("server").GetProperty("disks").EnumerateArray());
        // Names the drive, never the folders on it.
        Assert.DoesNotContain(hub.Catalog.Entries[0].Path.Replace("\\", "\\\\"), found.GetRawText());
    }

    [Fact]
    public async Task StartingUpIsNotAFaultAndSaysHowFarItIs()
    {
        await using var hub = await StartAsync();
        (hub.Catalog.Ready, hub.Catalog.ScannedAt, hub.Catalog.Reading, hub.Catalog.Entries) = (false, null, new(85, 139), []);
        using var admin = await hub.SignInAsync("admin");
        var found = await SignedInHub.JsonAsync(admin, Route);
        Assert.Equal(("starting", "starting", "starting"), (State(found, "reports"), State(found, "engine"), State(found, "schedules")));
        // Which databases there are is only known from the reports.
        Assert.Equal("starting", State(found, "logins"));
        var starting = found.GetProperty("reports").GetProperty("starting");
        Assert.Equal((85, 139), (starting.GetProperty("read").GetInt32(), starting.GetProperty("total").GetInt32()));
        // The dashboard says the same instead of "unavailable".
        var overview = await SignedInHub.JsonAsync(admin, "/api/admin/overview");
        Assert.Equal(85, overview.GetProperty("health").GetProperty("reports").GetProperty("starting").GetProperty("read").GetInt32());
    }

    [Fact]
    public async Task FilesThatCannotBeUsedAreNamedWithTheReason()
    {
        await using var hub = await StartAsync();
        hub.Catalog.Rejected =
        [
            "labels/Stock.rpt: worker exit code 5; diagnostic lines 2; HRESULT 80004005", "labels/Open.rpt: IOException",
            "labels/Private.rpt: UnauthorizedAccessException", "labels/Slow.rpt: TaskCanceledException",
            "labels/Old.rpt: rebuild and redeploy the Crystal worker", "gone: DirectoryNotFoundException",
            "locked: UnauthorizedAccessException", "odd: InvalidOperationException", "Duplicate report identifiers.",
        ];
        using var admin = await hub.SignInAsync("admin");
        var reports = (await SignedInHub.JsonAsync(admin, Route)).GetProperty("reports");
        Assert.Equal("attention", reports.GetProperty("state").GetString());
        Assert.Equal(
            [("Labels", "Stock.rpt", "unreadable"), ("Labels", "Open.rpt", "in-use"), ("Labels", "Private.rpt", "denied"),
             ("Labels", "Slow.rpt", "timeout"), ("Labels", "Old.rpt", "worker-outdated"), ("gone", null, "folder-missing"),
             ("locked", null, "folder-denied"), ("odd", null, "folder-invalid"), (null, null, "duplicates")],
            reports.GetProperty("problems").EnumerateArray().Select(row => (row.GetProperty("folder").GetString(),
                row.GetProperty("file").GetString(), row.GetProperty("reason").GetString())));

        (hub.Catalog.Ready, hub.Catalog.Entries, hub.Catalog.Rejected) = (false, [], ["The worker executable is unavailable."]);
        var found = await SignedInHub.JsonAsync(admin, Route);
        Assert.Equal(("failed", "failed"), (State(found, "reports"), State(found, "engine")));
        Assert.Equal("worker-missing", found.GetProperty("engine").GetProperty("reason").GetString());
    }

    [Fact]
    public async Task AScanThatNoLongerRunsIsNoticed()
    {
        await using var hub = await StartAsync();
        hub.Catalog.ScannedAt = hub.Time.GetUtcNow().AddMinutes(-40);
        using var admin = await hub.SignInAsync("admin");
        var reports = (await SignedInHub.JsonAsync(admin, Route)).GetProperty("reports");
        Assert.Equal(("attention", true), (reports.GetProperty("state").GetString(), reports.GetProperty("overdue").GetBoolean()));
    }

    [Fact]
    public async Task TheReportEngineIsAskedToReadAReport()
    {
        await using var hub = await StartAsync();
        using var admin = await hub.SignInAsync("admin");
        foreach (var (error, reason) in new (Exception, string)[]
        {
            (new InvalidOperationException(), "worker-missing"), (new System.ComponentModel.Win32Exception(2), "worker-missing"),
            (new InvalidDataException(CrystalCatalog.OutdatedWorker), "worker-outdated"),
            (new OperationCanceledException(), "timeout"), (new Exception("secret detail"), "worker-error"),
        })
        {
            hub.Catalog.Inspect = () => throw error;
            var found = await SignedInHub.JsonAsync(admin, Route);
            Assert.Equal(("failed", reason), (State(found, "engine"), found.GetProperty("engine").GetProperty("reason").GetString()));
            Assert.DoesNotContain("secret detail", found.GetRawText());
        }
    }

    [Fact]
    public async Task ReportDatabasesWithoutAUsableLoginAreListed()
    {
        await using var hub = await StartAsync();
        CrystalBinding Other(string id, string mode) => new(id, id, mode, null, new("DSN", id, "MSDASQL"));
        hub.Catalog.Entries = [hub.Catalog.Entries[0] with { Connections = [Plant, Other("new", "saved"), Other("lost", "saved"),
            Other("odd", "unconfigured"), Other("windows", "integrated")] }];
        // Saved under a key the server no longer has.
        await hub.WithDbAsync(db =>
        {
            db.ReportCredentials.Add(new() { ConnectionId = "lost", Source = "DSN", Database = "lost", Provider = "MSDASQL", Login = "reader",
                ProtectedPassword = "not-a-password", UpdatedAt = DateTimeOffset.UtcNow, UpdatedBy = "admin" });
            return db.SaveChangesAsync();
        });
        using var admin = await hub.SignInAsync("admin");
        var logins = (await SignedInHub.JsonAsync(admin, Route)).GetProperty("logins");
        Assert.Equal("attention", logins.GetProperty("state").GetString());
        Assert.Equal([("lost", "unreadable", 1), ("new", "needs-login", 1), ("odd", "unconfigured", 1), ("plant", "saved", 1), ("windows", "server", 1)],
            logins.GetProperty("databases").EnumerateArray().Select(row => (row.GetProperty("id").GetString()!,
                row.GetProperty("status").GetString()!, row.GetProperty("reports").GetInt32())).Order());
    }

    [Fact]
    public async Task ASavedLoginIsTestedOnlyWhenAskedAndNeverShown()
    {
        await using var hub = await StartAsync();
        using var admin = await hub.SignInAsync("admin");
        await SignedInHub.JsonAsync(admin, Route);
        Assert.Equal(0, hub.Catalog.Verified);

        async Task<string> TestAsync(string id = "plant")
        {
            using var response = await admin.PostAsync($"{Route}/databases/{id}", null);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var text = await response.Content.ReadAsStringAsync();
            Assert.DoesNotContain("Plant-Password", text);
            return JsonDocument.Parse(text).RootElement.GetProperty("result").GetString()!;
        }
        Assert.Equal("accepted", await TestAsync());
        Assert.Equal(("reader", "Plant-Password"), (hub.Catalog.Given!.Login, hub.Catalog.Given.Password));
        hub.Catalog.Verify = Results.Problem("Refused.", statusCode: 422, extensions: new Dictionary<string, object?> { ["code"] = "credentials-rejected" });
        Assert.Equal("credentials-rejected", await TestAsync());
        hub.Catalog.Verify = Results.StatusCode(429);
        Assert.Equal("busy", await TestAsync());
        using var unknown = await admin.PostAsync($"{Route}/databases/nothing", null);
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
        Assert.Equal(3, hub.Catalog.Verified);
        admin.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        using var forged = await admin.PostAsync($"{Route}/databases/plant", null);
        Assert.Equal(HttpStatusCode.BadRequest, forged.StatusCode);
        Assert.Equal(3, hub.Catalog.Verified);
    }

    [Fact]
    public async Task FailedRunsOfTheLastDayAreCountedByReportAndReason()
    {
        await using var hub = await StartAsync();
        var now = hub.Time.GetUtcNow();
        await hub.WithDbAsync(db =>
        {
            void Add(string report, string kind, int hours, string? reason = null) =>
                db.ReportEvents.Add(new("asha", report, Guid.NewGuid(), kind, now.AddHours(-hours)) { Reason = reason });
            Add("daily", "run-completed", 1);
            Add("daily", "run-failed", 2, "timeout");
            Add("daily", "run-failed", 1, "timeout");
            Add("removed", "run-failed", 3, "datasource-signin-failed");
            Add("daily", "run-failed", 30, "timeout");
            return db.SaveChangesAsync();
        });
        using var admin = await hub.SignInAsync("admin");
        var runs = (await SignedInHub.JsonAsync(admin, Route)).GetProperty("runs");
        Assert.Equal(("attention", 1, 3), (runs.GetProperty("state").GetString(), runs.GetProperty("completed").GetInt32(), runs.GetProperty("failed").GetInt32()));
        Assert.Equal([("Daily production", "timeout", 2), (null, "datasource-signin-failed", 1)],
            runs.GetProperty("failures").EnumerateArray().Select(row => (row.GetProperty("name").GetString(),
                row.GetProperty("reason").GetString()!, row.GetProperty("count").GetInt32())));
    }

    [Fact]
    public async Task ScheduledReportsThatAreLateStuckOrFailedAreCounted()
    {
        await using var hub = await StartAsync();
        await hub.CheckSchedulesAsync();
        var now = hub.Time.GetUtcNow();
        // Queued after the scheduler's turn, so it leaves them alone.
        hub.Catalog.Ready = false;
        await hub.WithDbAsync(db =>
        {
            HubSchedule Schedule(DateTimeOffset next)
            {
                var row = new HubSchedule { Id = Guid.NewGuid(), UserId = "asha", ReportId = "daily", Values = "{}", Frequency = "daily",
                    TimeZone = "Asia/Kolkata", NextRunAt = next, CreatedAt = now };
                db.Schedules.Add(row);
                return row;
            }
            Schedule(now.AddMinutes(-20));
            var good = Schedule(now.AddHours(5));
            void Run(string status, int minutes, string? reason = null) => db.ScheduledRuns.Add(new()
            {
                Id = Guid.NewGuid(), ScheduleId = good.Id, DueAt = now.AddMinutes(-minutes), NotBefore = now.AddMinutes(-minutes), Status = status,
                StartedAt = status == "waiting" ? null : now.AddMinutes(-minutes), FinishedAt = status == "failed" ? now.AddMinutes(-minutes) : null, Reason = reason,
            });
            Run("waiting", 30);
            Run("waiting", 1);
            Run("running", 2);
            Run("running", 45);
            Run("failed", 60, "timeout");
            Run("failed", 60 * 30, "timeout");
            return db.SaveChangesAsync();
        });
        hub.Catalog.Ready = true;
        using var admin = await hub.SignInAsync("admin");
        var schedules = (await SignedInHub.JsonAsync(admin, Route)).GetProperty("schedules");
        int Count(string name) => schedules.GetProperty(name).GetInt32();
        Assert.Equal("attention", schedules.GetProperty("state").GetString());
        Assert.Equal((2, 2, 1, 1), (Count("total"), Count("late"), Count("stuck"), Count("failed")));
        Assert.Equal("Daily production", Assert.Single(schedules.GetProperty("failures").EnumerateArray()).GetProperty("name").GetString());
    }

    [Theory]
    [InlineData(100, "working")]
    [InlineData(3, "attention")]
    [InlineData(0, "failed")]
    public void ADiskThatIsNearlyFullIsNoticed(long gigabytes, string state) =>
        Assert.Equal(state, DiagnosticEndpoints.DiskState((gigabytes << 30) + (100 << 20)));

    [Fact]
    public async Task ATableTheDatabaseDoesNotHaveYetIsNamed()
    {
        var answers = new MissingTables();
        var options = new DbContextOptionsBuilder<HubIdentityDb>().UseSqlServer("Server=none;Database=none")
            .AddInterceptors(answers, new NoConnection()).Options;
        await using var db = new HubIdentityDb(options);
        // 208 no such table, 207 no such column, 229 not allowed to read it: only the first two are a missing update.
        answers.Errors["[ReportTitles]"] = 208;
        answers.Errors["[SavedSets]"] = 207;
        answers.Errors["[AspNetUserTokens]"] = 229;
        Assert.Equal(["ReportTitles", "SavedSets"], await DiagnosticEndpoints.MissingTablesAsync(db, default));
        Assert.Contains(answers.Sent, sql => sql.StartsWith("SELECT TOP (0) ", StringComparison.Ordinal) && sql.Contains("[NextRunAt]") && sql.EndsWith("FROM [Schedules]"));
        Assert.All(answers.Sent, sql => Assert.StartsWith("SELECT TOP (0) ", sql));
    }

    [Fact]
    public async Task TheFirstReadingOfTheFoldersSaysHowFarItIsAndWhichFilesItCouldNotUse()
    {
        var directory = Directory.CreateTempSubdirectory("1reports-reading-test-");
        try
        {
            var worker = Path.Combine(directory.FullName, "worker.cmd");
            // Reads nothing until the test says so.
            File.WriteAllText(worker, string.Join("\r\n", "@echo off", ":wait",
                "if exist \"%~dp0go.txt\" goto go", "ping -n 2 127.0.0.1 >nul", "goto wait", ":go",
                "echo {\"prompts\":[],\"dataSources\":[]}", "exit /b 0", ""));
            var folder = directory.CreateSubdirectory("reports");
            for (var index = 0; index < 3; index++) File.WriteAllText(Path.Combine(folder.FullName, $"R{index}.rpt"), $"report {index}");
            File.WriteAllBytes(Path.Combine(folder.FullName, "Empty.rpt"), []);
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Crystal:WorkerPath"] = worker,
                ["Crystal:Roots:labels:Path"] = folder.FullName,
                ["Crystal:Roots:labels:Roles:0"] = "Employee",
            }).Build();
            using var catalog = new CrystalCatalog(configuration, new Site(directory.FullName), NullLogger<CrystalCatalog>.Instance);
            Assert.Null(catalog.Reading);

            await catalog.StartAsync(default);
            // The empty file is refused at once; the first real one waits for the worker.
            await UntilAsync(() => catalog.Reading is { Total: 4, Read: < 4 });
            Assert.False(catalog.Ready);
            File.WriteAllText(Path.Combine(directory.FullName, "go.txt"), "");
            await UntilAsync(() => catalog.Ready);
            Assert.Null(catalog.Reading);
            Assert.Equal(3, catalog.Entries.Length);
            Assert.StartsWith("labels/Empty.rpt: ", Assert.Single(catalog.Rejected));
            await catalog.StopAsync(default);
        }
        finally { directory.Delete(recursive: true); }
    }

    private static string State(JsonElement found, string part) => found.GetProperty(part).GetProperty("state").GetString()!;

    private static async Task<DiagnosedHub> StartAsync()
    {
        var catalog = new OneReport();
        var hub = await SignedInHub.StartAsync(services =>
        {
            services.RemoveAll<ICrystalReportCatalog>();
            services.AddSingleton<ICrystalReportCatalog>(catalog);
        });
        catalog.ScannedAt = hub.Time.GetUtcNow();
        await hub.Factory.Services.GetRequiredService<IReportCredentialStore>().SaveAsync(Plant, "reader", "Plant-Password", "admin", default);
        return new(hub, catalog);
    }

    private sealed record DiagnosedHub(SignedInHub Hub, OneReport Catalog) : IAsyncDisposable
    {
        internal SignedInHub.Clock Time => Hub.Time;
        internal Task<HttpClient> SignInAsync(string user) => Hub.SignInAsync(user);
        internal Task<T> WithDbAsync<T>(Func<HubIdentityDb, Task<T>> work) => Hub.WithDbAsync(work);
        internal Task CheckSchedulesAsync() => Hub.Factory.Services.GetRequiredService<ScheduleRunner>().CheckAsync(default);
        public async ValueTask DisposeAsync()
        {
            await Hub.DisposeAsync();
            File.Delete(Catalog.Entries.FirstOrDefault()?.Path ?? OneReport.File);
        }
    }

    /// <summary>One report in one folder, with every answer the tests need to change.</summary>
    private sealed class OneReport : ICrystalReportCatalog
    {
        internal static readonly string File = Path.Combine(Path.GetTempPath(), $"1reports-diagnostics-{Guid.NewGuid():N}.rpt");
        internal OneReport() => System.IO.File.WriteAllText(File, "template");
        public CrystalEntry[] Entries { get; set; } =
            [new("daily", "Daily production", "Production", "v1", [], File, Path.GetTempPath(), [], DateTime.UtcNow, "", "", [Plant])];
        public bool Ready { get; set; } = true;
        public DateTimeOffset? ScannedAt { get; set; }
        public CrystalProgress? Reading { get; set; }
        public string[] Rejected { get; set; } = [];
        internal Func<CrystalInspection> Inspect { get; set; } = () => new([], []);
        internal IResult? Verify { get; set; }
        internal int Verified { get; private set; }
        internal StoredCredential? Given { get; private set; }
        public IResult OperatorStatus() => Results.Ok();
        public CrystalRoot[] Roots() => [new("labels", "Labels", Path.GetTempPath(), true)];
        public CrystalBinding[] Bind(CrystalDataSource[] sources) => [];
        public void Rescan() { }
        public async Task<CrystalInspection> InspectAsync(byte[] template, CancellationToken cancellation)
        {
            await Task.Yield();
            return Inspect();
        }
        public Task<IResult?> VerifyAsync(byte[] template, CrystalBinding connection, StoredCredential credential, string subject,
            CancellationToken cancellation)
        {
            Verified++;
            Given = credential;
            return Task.FromResult(Verify);
        }
        public Task<IResult> RenderAsync(CrystalEntry entry, CrystalRequest request, string subject, CancellationToken cancellation,
            Func<RenderStep, Task>? onStep = null) => throw new NotSupportedException();
        public Task<string[]> NeedsSetupAsync(CrystalBinding[] connections, CancellationToken cancellation) => Task.FromResult(Array.Empty<string>());
    }

    private sealed class NoConnection : DbConnectionInterceptor
    {
        public override ValueTask<InterceptionResult> ConnectionOpeningAsync(DbConnection connection, ConnectionEventData eventData,
            InterceptionResult result, CancellationToken cancellationToken = default) => new(InterceptionResult.Suppress());
    }

    /// <summary>A SQL Server that refuses some tables with an error number and finds the others.</summary>
    private sealed class MissingTables : DbCommandInterceptor
    {
        internal Dictionary<string, int> Errors { get; } = [];
        internal List<string> Sent { get; } = [];
        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command, CommandEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            Sent.Add(command.CommandText);
            foreach (var (table, number) in Errors)
                if (command.CommandText.EndsWith($"FROM {table}", StringComparison.Ordinal)) throw Error(number);
            return new(InterceptionResult<int>.SuppressWithResult(0));
        }

        /// <summary>SqlException has no public constructor.</summary>
        private static SqlException Error(int number)
        {
            const BindingFlags any = BindingFlags.Instance | BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public;
            object Make(ConstructorInfo made, params (Type Type, object Value)[] known) => made.Invoke(made.GetParameters().Select(parameter =>
                known.FirstOrDefault(item => item.Type == parameter.ParameterType).Value
                ?? (parameter.ParameterType == typeof(string) ? "" : parameter.ParameterType.IsValueType ? Activator.CreateInstance(parameter.ParameterType) : null)).ToArray());
            var error = Make(typeof(SqlError).GetConstructors(any)[0]);
            foreach (var field in typeof(SqlError).GetFields(any).Where(field => field.FieldType == typeof(int)
                && field.Name.Contains("number", StringComparison.OrdinalIgnoreCase) && !field.Name.Contains("line", StringComparison.OrdinalIgnoreCase)))
                field.SetValue(error, number);
            Assert.Equal(number, ((SqlError)error).Number);
            var errors = (SqlErrorCollection)typeof(SqlErrorCollection).GetConstructors(any)[0].Invoke(null);
            typeof(SqlErrorCollection).GetMethod("Add", any)!.Invoke(errors, [error]);
            var create = typeof(SqlException).GetMethods(any).First(method => method.Name == "CreateException" && method.GetParameters().Length == 2);
            return (SqlException)create.Invoke(null, [errors, ""])!;
        }
    }

    private static async Task UntilAsync(Func<bool> happened)
    {
        for (var tries = 0; !happened(); tries++)
        {
            Assert.True(tries < 300, "It did not happen within 30 seconds.");
            await Task.Delay(100);
        }
    }

    private sealed class Site(string root) : IWebHostEnvironment
    {
        public string WebRootPath { get; set; } = Path.Combine(root, "wwwroot");
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public string ApplicationName { get; set; } = "1Reports";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
        public string ContentRootPath { get; set; } = root;
        public string EnvironmentName { get; set; } = "Development";
    }
}
