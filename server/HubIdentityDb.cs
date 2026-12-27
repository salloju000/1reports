using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;

internal sealed class HubIdentityDb(DbContextOptions<HubIdentityDb> options)
    : IdentityDbContext<IdentityUser, IdentityRole, string>(options)
{
    internal DbSet<HubFavorite> Favorites => Set<HubFavorite>();
    internal DbSet<HubReportEvent> ReportEvents => Set<HubReportEvent>();
    internal DbSet<HubReportCredential> ReportCredentials => Set<HubReportCredential>();
    internal DbSet<HubDepartment> Departments => Set<HubDepartment>();
    internal DbSet<HubUserProfile> UserProfiles => Set<HubUserProfile>();
    internal DbSet<HubDepartmentReport> DepartmentReports => Set<HubDepartmentReport>();
    internal DbSet<HubOrganization> Organization => Set<HubOrganization>();
    internal DbSet<HubReportTitle> ReportTitles => Set<HubReportTitle>();
    internal DbSet<HubUserSession> UserSessions => Set<HubUserSession>();
    internal DbSet<HubAuditEvent> AuditEvents => Set<HubAuditEvent>();
    internal DbSet<HubAlert> Alerts => Set<HubAlert>();
    internal DbSet<HubSavedSet> SavedSets => Set<HubSavedSet>();
    internal DbSet<HubSchedule> Schedules => Set<HubSchedule>();
    internal DbSet<HubScheduledRun> ScheduledRuns => Set<HubScheduledRun>();
    internal DbSet<HubScheduledFile> ScheduledFiles => Set<HubScheduledFile>();

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);
        // The Administrator role is created with the first administrator; these two come with the database.
        builder.Entity<IdentityRole>().HasData(
            Role("7b6f1c52-0000-4000-8000-000000000001", HubRole.UserManager),
            Role("7b6f1c52-0000-4000-8000-000000000002", HubRole.Auditor));
        builder.Entity<HubFavorite>(entity =>
        {
            entity.HasKey(row => new { row.UserId, row.ReportId });
            entity.Property(row => row.ReportId).HasMaxLength(64);
            entity.HasOne<IdentityUser>().WithMany().HasForeignKey(row => row.UserId);
        });
        builder.Entity<HubReportEvent>(entity =>
        {
            entity.HasKey(row => new { row.UserId, row.ReportId, row.InteractionId, row.Kind });
            entity.Property(row => row.ReportId).HasMaxLength(64);
            entity.Property(row => row.Kind).HasMaxLength(20);
            entity.Property(row => row.Reason).HasMaxLength(HubReportEvent.MaxReason);
            entity.HasIndex(row => new { row.UserId, row.At });
            entity.HasIndex(row => row.At);
            entity.HasOne<IdentityUser>().WithMany().HasForeignKey(row => row.UserId);
        });
        builder.Entity<HubReportCredential>(entity =>
        {
            entity.HasKey(row => row.ConnectionId);
            entity.Property(row => row.ConnectionId).HasMaxLength(16);
            entity.Property(row => row.Source).HasMaxLength(256);
            entity.Property(row => row.Database).HasMaxLength(256);
            entity.Property(row => row.Provider).HasMaxLength(128);
            entity.Property(row => row.Login).HasMaxLength(128);
            entity.Property(row => row.UpdatedBy).HasMaxLength(450);
        });
        builder.Entity<HubDepartment>(entity =>
        {
            entity.HasKey(row => row.Id);
            entity.Property(row => row.Name).HasMaxLength(HubDepartment.MaxName);
            entity.Property(row => row.Description).HasMaxLength(HubDepartment.MaxDescription);
            entity.HasIndex(row => row.Name).IsUnique();
            entity.HasData(HubDepartment.Defaults);
        });
        builder.Entity<HubUserProfile>(entity =>
        {
            entity.HasKey(row => row.UserId);
            entity.Property(row => row.FullName).HasMaxLength(HubUserProfile.MaxFullName);
            entity.Property(row => row.PreferredView).HasMaxLength(16);
            entity.Property(row => row.Density).HasMaxLength(16);
            entity.Property(row => row.SuspendedReason).HasMaxLength(HubUserProfile.MaxReason);
            entity.Property(row => row.RestrictedReason).HasMaxLength(HubUserProfile.MaxReason);
            entity.HasOne<IdentityUser>().WithOne().HasForeignKey<HubUserProfile>(row => row.UserId)
                .OnDelete(DeleteBehavior.Cascade);
            // A department with people in it cannot be removed: move them first.
            entity.HasOne<HubDepartment>().WithMany().HasForeignKey(row => row.DepartmentId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasIndex(row => row.DepartmentId);
        });
        builder.Entity<HubReportTitle>(entity =>
        {
            entity.HasKey(row => row.ReportId);
            entity.Property(row => row.ReportId).HasMaxLength(64);
            entity.Property(row => row.Title).HasMaxLength(HubReportTitle.MaxTitle);
            entity.Property(row => row.UpdatedBy).HasMaxLength(450);
        });
        builder.Entity<HubOrganization>(entity =>
        {
            entity.ToTable("Organization");
            entity.HasKey(row => row.Id);
            entity.Property(row => row.Id).ValueGeneratedNever();
            entity.Property(row => row.Name).HasMaxLength(HubOrganization.MaxName);
            entity.Property(row => row.LogoContentType).HasMaxLength(32);
            entity.Property(row => row.UpdatedBy).HasMaxLength(450);
        });
        builder.Entity<HubUserSession>(entity =>
        {
            entity.HasKey(row => row.Id);
            entity.Property(row => row.Id).ValueGeneratedNever();
            entity.Property(row => row.EndReason).HasMaxLength(20);
            entity.Property(row => row.EndedBy).HasMaxLength(450);
            entity.Property(row => row.IpAddress).HasMaxLength(45);
            entity.Property(row => row.Browser).HasMaxLength(40);
            entity.Property(row => row.Platform).HasMaxLength(40);
            entity.Property(row => row.Device).HasMaxLength(20);
            entity.HasIndex(row => new { row.UserId, row.CreatedAt });
            entity.HasIndex(row => row.ExpiresAt);
            entity.HasOne<IdentityUser>().WithMany().HasForeignKey(row => row.UserId).OnDelete(DeleteBehavior.Cascade);
        });
        builder.Entity<HubAuditEvent>(entity =>
        {
            entity.HasKey(row => row.Id);
            entity.Property(row => row.Kind).HasMaxLength(40);
            entity.Property(row => row.ActorId).HasMaxLength(450);
            entity.Property(row => row.ActorName).HasMaxLength(HubAuditEvent.MaxName);
            entity.Property(row => row.TargetType).HasMaxLength(20);
            entity.Property(row => row.TargetId).HasMaxLength(450);
            entity.Property(row => row.TargetName).HasMaxLength(HubAuditEvent.MaxName);
            entity.Property(row => row.Detail).HasMaxLength(HubAuditEvent.MaxDetail);
            entity.Property(row => row.IpAddress).HasMaxLength(45);
            entity.HasIndex(row => row.At);
            entity.HasIndex(row => new { row.Kind, row.At });
            entity.HasIndex(row => new { row.TargetId, row.At });
            entity.HasIndex(row => new { row.ActorId, row.At });
        });
        builder.Entity<HubAlert>(entity =>
        {
            entity.ToTable("AdminAlerts");
            entity.HasKey(row => row.Id);
            entity.Property(row => row.Kind).HasMaxLength(40);
            entity.Property(row => row.Subject).HasMaxLength(HubAlert.MaxSubject);
            entity.Property(row => row.SubjectName).HasMaxLength(HubAuditEvent.MaxName);
            entity.Property(row => row.Detail).HasMaxLength(HubAlert.MaxDetail);
            entity.Property(row => row.ReviewedBy).HasMaxLength(450);
            entity.Property(row => row.ReviewedByName).HasMaxLength(HubAuditEvent.MaxName);
            entity.HasIndex(row => new { row.ReviewedAt, row.LastAt });
            entity.HasIndex(row => new { row.Kind, row.Subject });
        });
        builder.Entity<HubSavedSet>(entity =>
        {
            entity.HasKey(row => row.Id);
            entity.Property(row => row.Id).ValueGeneratedNever();
            entity.Property(row => row.ReportId).HasMaxLength(64);
            entity.Property(row => row.Name).HasMaxLength(HubSavedSet.MaxName);
            entity.HasIndex(row => new { row.UserId, row.ReportId, row.Name }).IsUnique();
            entity.HasIndex(row => row.ReportId);
            entity.HasOne<IdentityUser>().WithMany().HasForeignKey(row => row.UserId).OnDelete(DeleteBehavior.Cascade);
        });
        builder.Entity<HubSchedule>(entity =>
        {
            entity.HasKey(row => row.Id);
            entity.Property(row => row.Id).ValueGeneratedNever();
            entity.Property(row => row.ReportId).HasMaxLength(64);
            entity.Property(row => row.Frequency).HasMaxLength(10);
            entity.Property(row => row.TimeZone).HasMaxLength(HubSchedule.MaxTimeZone);
            // Whoever moves a schedule on to its next time makes the report, so it is only made once.
            entity.Property(row => row.NextRunAt).IsConcurrencyToken();
            entity.HasIndex(row => row.UserId);
            entity.HasIndex(row => row.NextRunAt);
            entity.HasOne<IdentityUser>().WithMany().HasForeignKey(row => row.UserId).OnDelete(DeleteBehavior.Cascade);
        });
        builder.Entity<HubScheduledRun>(entity =>
        {
            entity.HasKey(row => row.Id);
            entity.Property(row => row.Id).ValueGeneratedNever();
            entity.Property(row => row.Status).HasMaxLength(10);
            entity.Property(row => row.Reason).HasMaxLength(HubReportEvent.MaxReason);
            // Likewise for whoever starts the run.
            entity.Property(row => row.StartedAt).IsConcurrencyToken();
            entity.HasIndex(row => new { row.ScheduleId, row.DueAt });
            entity.HasIndex(row => new { row.Status, row.NotBefore });
            entity.HasIndex(row => row.DueAt);
            entity.HasOne<HubSchedule>().WithMany().HasForeignKey(row => row.ScheduleId).OnDelete(DeleteBehavior.Cascade);
        });
        builder.Entity<HubScheduledFile>(entity =>
        {
            entity.HasKey(row => row.RunId);
            entity.HasOne<HubScheduledRun>().WithOne().HasForeignKey<HubScheduledFile>(row => row.RunId).OnDelete(DeleteBehavior.Cascade);
        });
        builder.Entity<HubDepartmentReport>(entity =>
        {
            entity.HasKey(row => new { row.DepartmentId, row.ReportId });
            entity.Property(row => row.ReportId).HasMaxLength(64);
            entity.Property(row => row.AssignedBy).HasMaxLength(450);
            entity.HasIndex(row => row.ReportId);
            // Removing a department removes its collection; the reports themselves are untouched.
            entity.HasOne<HubDepartment>().WithMany().HasForeignKey(row => row.DepartmentId)
                .OnDelete(DeleteBehavior.Cascade);
        });
    }

    /// <summary>A role with fixed ids, so the seed is the same in every migration.</summary>
    private static IdentityRole Role(string id, string name) =>
        new() { Id = id, Name = name, NormalizedName = name.ToUpperInvariant(), ConcurrencyStamp = id };
}

/// <summary>An organisational unit people belong to. Each person belongs to at most one department.</summary>
internal sealed class HubDepartment
{
    internal const int MaxName = 100;
    internal const int MaxDescription = 300;
    public Guid Id { get; set; }
    public required string Name { get; set; }
    public string? Description { get; set; }
    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>
    /// The departments of a typical flexible packaging converter, seeded once so a new installation
    /// starts organised. Administrators can rename, add or remove them afterwards.
    /// </summary>
    internal static readonly HubDepartment[] Defaults = Seed(
        ("Management", "Plant leadership and general management."),
        ("Sales & Customer Service", "Enquiries, orders, artwork approvals and customer communication."),
        ("Planning & Production Control", "Job planning, scheduling and machine loading."),
        ("Pre-press & Cylinders", "Artwork, colour separation, plates and gravure cylinders."),
        ("Extrusion", "Blown and cast film extrusion."),
        ("Printing", "Rotogravure and flexographic printing."),
        ("Lamination", "Solvent-based and solventless lamination."),
        ("Slitting & Rewinding", "Slitting, rewinding and roll finishing."),
        ("Pouching & Bag Making", "Pouch, bag and sleeve conversion."),
        ("Quality Assurance", "Incoming, in-process and final inspection; lab testing."),
        ("Stores & Inventory", "Raw materials, inks, adhesives, WIP and finished goods."),
        ("Dispatch & Logistics", "Packing, labelling and shipments."),
        ("Purchase", "Procurement of substrates, inks, adhesives and spares."),
        ("Maintenance & Utilities", "Machine maintenance, utilities and engineering."),
        ("Accounts & Finance", "Costing, billing and accounts."),
        ("HR & Administration", "People, payroll and plant administration."),
        ("IT & Systems", "ERP, reports and IT infrastructure."),
        ("Estimation", "Job costing, quotations and material estimates."));

    private static HubDepartment[] Seed(params (string Name, string Description)[] rows) =>
        rows.Select((row, index) => new HubDepartment
        {
            // Fixed ids keep the seed stable across migrations.
            Id = new Guid($"d3a1e0f0-0000-4000-8000-{index + 1:D12}"),
            Name = row.Name,
            Description = row.Description,
            CreatedAt = new DateTimeOffset(2026, 11, 18, 0, 0, 0, TimeSpan.Zero),
        }).ToArray();
}

/// <summary>
/// The organisation's own name and logo, shown in the workspace header. One row (Id 1), set by administrators.
/// The logo is a small raster image kept in the database, so it travels with backups and needs no file share.
/// </summary>
/// <summary>A title an administrator gave a report, shown instead of its file name. The file is not renamed.</summary>
internal sealed class HubReportTitle
{
    internal const int MaxTitle = 120;
    public string ReportId { get; set; } = "";
    public string Title { get; set; } = "";
    public DateTimeOffset UpdatedAt { get; set; }
    public string? UpdatedBy { get; set; }
}

internal sealed class HubOrganization
{
    internal const int SingletonId = 1;
    internal const int MaxName = 100;
    internal const int MaxLogoBytes = 512 * 1024;
    public int Id { get; set; } = SingletonId;
    public string? Name { get; set; }
    public byte[]? Logo { get; set; }
    public string? LogoContentType { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public string? UpdatedBy { get; set; }
}

/// <summary>Directory details kept alongside an Identity account: who the person is and where they work.</summary>
internal sealed class HubUserProfile
{
    internal const int MaxFullName = 200;
    internal const int MaxReason = 200;
    public required string UserId { get; set; }
    public required string FullName { get; set; }
    public Guid? DepartmentId { get; set; }
    /// <summary>The person's own display preferences (Settings), null until they save them.</summary>
    public string? PreferredView { get; set; }
    public string? Density { get; set; }
    /// <summary>When the account was added; null for accounts older than this column.</summary>
    public DateTimeOffset? CreatedAt { get; set; }
    /// <summary>The person can't sign in until then. In the past it means nothing: a suspension ends by itself.</summary>
    public DateTimeOffset? SuspendedUntil { get; set; }
    public string? SuspendedReason { get; set; }
    /// <summary>The person can sign in and look around but not run reports.</summary>
    public bool Restricted { get; set; }
    public string? RestrictedReason { get; set; }

    internal bool IsSuspended(DateTimeOffset now) => SuspendedUntil > now;
}

/// <summary>
/// One sign-in on one browser, from signing in until it ends. The cookie carries the id inside its encrypted
/// ticket, and every request checks that the session is still open (see <see cref="HubSessions"/>), so the id on
/// its own is only a name for the row and cannot be used to sign in.
/// </summary>
internal sealed class HubUserSession
{
    public Guid Id { get; set; }
    public required string UserId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    /// <summary>The last request of any kind, including the app's own background checks.</summary>
    public DateTimeOffset LastSeenAt { get; set; }
    /// <summary>The last request made while the person was using the app.</summary>
    public DateTimeOffset LastActiveAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    /// <summary>Set when the session was ended before it expired, with one of <see cref="SessionEnd"/>'s reasons.</summary>
    public DateTimeOffset? EndedAt { get; set; }
    public string? EndReason { get; set; }
    public string? EndedBy { get; set; }
    public string? IpAddress { get; set; }
    public string? Browser { get; set; }
    public string? Platform { get; set; }
    public string? Device { get; set; }
}

/// <summary>
/// Something an administrator or a person's sign-in did, kept as a record. Rows are only ever added. The names are
/// copied in and nothing refers to the accounts, so the record still reads the same after they change.
/// </summary>
internal sealed class HubAuditEvent
{
    internal const int MaxName = 256;
    internal const int MaxDetail = 1000;
    public long Id { get; set; }
    public DateTimeOffset At { get; set; }
    public required string Kind { get; set; }
    public string? ActorId { get; set; }
    public string? ActorName { get; set; }
    public string? TargetType { get; set; }
    public string? TargetId { get; set; }
    public string? TargetName { get; set; }
    public string? Detail { get; set; }
    public string? IpAddress { get; set; }
    public Guid? SessionId { get; set; }
}

/// <summary>
/// Something administrators should look at (see <see cref="HubAlerts"/>). While it is unreviewed, the same thing
/// happening again to the same subject raises <see cref="Count"/> instead of adding a row.
/// </summary>
internal sealed class HubAlert
{
    internal const int MaxSubject = 100;
    internal const int MaxDetail = 300;
    public long Id { get; set; }
    public required string Kind { get; set; }
    /// <summary>What it is about: a user id, an address, or the part of the system.</summary>
    public required string Subject { get; set; }
    public string? SubjectName { get; set; }
    public string? Detail { get; set; }
    public DateTimeOffset FirstAt { get; set; }
    public DateTimeOffset LastAt { get; set; }
    public int Count { get; set; } = 1;
    public DateTimeOffset? ReviewedAt { get; set; }
    public string? ReviewedBy { get; set; }
    public string? ReviewedByName { get; set; }
}

/// <summary>
/// The database login saved by an administrator for one report data source. The password is held
/// only as a Data Protection payload bound to the connection id, never in plain text.
/// </summary>
internal sealed class HubReportCredential
{
    public required string ConnectionId { get; set; }
    public required string Source { get; set; }
    public required string Database { get; set; }
    public required string Provider { get; set; }
    public required string Login { get; set; }
    public required string ProtectedPassword { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public required string UpdatedBy { get; set; }
}

/// <summary>
/// A report in a department's collection. Everyone in the department may open and run it, in addition
/// to the reports their roles already allow. The report stays in the global library either way.
/// </summary>
internal sealed record HubDepartmentReport(Guid DepartmentId, string ReportId, DateTimeOffset AssignedAt, string AssignedBy);
internal sealed record HubFavorite(string UserId, string ReportId);
internal sealed record HubReportEvent(string UserId, string ReportId, Guid InteractionId, string Kind, DateTimeOffset At)
{
    internal const int MaxReason = 40;
    /// <summary>How long a run took; null for other events, and for runs before this was recorded.</summary>
    public int? Milliseconds { get; init; }
    /// <summary>Why a run failed: one of <see cref="RunFailure"/>'s codes, never a message from the database.</summary>
    public string? Reason { get; init; }
}

/// <summary>
/// A report's parameters saved under a name, by one person or shared with everyone who can open the report. The
/// values are what a run submits, as JSON, except that a date may be a marker for one that moves (see
/// <see cref="MovingDate"/>).
/// </summary>
internal sealed class HubSavedSet
{
    internal const int MaxName = 60;
    public Guid Id { get; set; }
    public required string UserId { get; set; }
    public required string ReportId { get; set; }
    public required string Name { get; set; }
    public required string Values { get; set; }
    public bool Shared { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>A report made for one person every day, week or month (see <see cref="ScheduleRunner"/>).</summary>
internal sealed class HubSchedule
{
    internal const int MaxTimeZone = 64;
    public Guid Id { get; set; }
    public required string UserId { get; set; }
    public required string ReportId { get; set; }
    /// <summary>The parameters, as in <see cref="HubSavedSet.Values"/>.</summary>
    public required string Values { get; set; }
    /// <summary>One of <see cref="ScheduleTime"/>'s, with the day of the week (0 is Sunday) or of the month.</summary>
    public required string Frequency { get; set; }
    public int Day { get; set; }
    /// <summary>The time of day, in minutes after midnight in <see cref="TimeZone"/>.</summary>
    public int Minutes { get; set; }
    public required string TimeZone { get; set; }
    public DateTimeOffset NextRunAt { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

internal static class ScheduledRunStatus
{
    internal const string Waiting = "waiting", Running = "running", Ready = "ready", Failed = "failed";
}

/// <summary>One report a schedule asked for, kept for <see cref="ScheduleRunner.Keep"/>.</summary>
internal sealed class HubScheduledRun
{
    public Guid Id { get; set; }
    public Guid ScheduleId { get; set; }
    /// <summary>The time it is for. Dates that move are worked out for this day, however late the report is made.</summary>
    public DateTimeOffset DueAt { get; set; }
    /// <summary>When it may be started: later than <see cref="DueAt"/> while waiting to be tried again.</summary>
    public DateTimeOffset NotBefore { get; set; }
    public string Status { get; set; } = ScheduledRunStatus.Waiting;
    public int Attempts { get; set; }
    public DateTimeOffset? StartedAt { get; set; }
    public DateTimeOffset? FinishedAt { get; set; }
    /// <summary>Why it failed: one of <see cref="RunFailure"/>'s codes, "no-access", "account-restricted", "report-missing" or "parameters-changed".</summary>
    public string? Reason { get; set; }
    /// <summary>The parameters it was made with, its dates worked out.</summary>
    public string? Values { get; set; }
    public DateTimeOffset? OpenedAt { get; set; }

    internal static HubScheduledRun For(HubSchedule schedule, DateTimeOffset due) =>
        new() { Id = Guid.NewGuid(), ScheduleId = schedule.Id, DueAt = due, NotBefore = due };
}

/// <summary>The PDF of a run, apart from it so that listing runs never reads one.</summary>
internal sealed class HubScheduledFile
{
    public Guid RunId { get; set; }
    public required byte[] Content { get; set; }
}
