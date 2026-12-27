IF OBJECT_ID(N'[__EFMigrationsHistory]') IS NULL
BEGIN
    CREATE TABLE [__EFMigrationsHistory] (
        [MigrationId] nvarchar(150) NOT NULL,
        [ProductVersion] nvarchar(32) NOT NULL,
        CONSTRAINT [PK___EFMigrationsHistory] PRIMARY KEY ([MigrationId])
    );
END;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE TABLE [AspNetRoles] (
        [Id] nvarchar(450) NOT NULL,
        [Name] nvarchar(256) NULL,
        [NormalizedName] nvarchar(256) NULL,
        [ConcurrencyStamp] nvarchar(max) NULL,
        CONSTRAINT [PK_AspNetRoles] PRIMARY KEY ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE TABLE [AspNetUsers] (
        [Id] nvarchar(450) NOT NULL,
        [UserName] nvarchar(256) NULL,
        [NormalizedUserName] nvarchar(256) NULL,
        [Email] nvarchar(256) NULL,
        [NormalizedEmail] nvarchar(256) NULL,
        [EmailConfirmed] bit NOT NULL,
        [PasswordHash] nvarchar(max) NULL,
        [SecurityStamp] nvarchar(max) NULL,
        [ConcurrencyStamp] nvarchar(max) NULL,
        [PhoneNumber] nvarchar(max) NULL,
        [PhoneNumberConfirmed] bit NOT NULL,
        [TwoFactorEnabled] bit NOT NULL,
        [LockoutEnd] datetimeoffset NULL,
        [LockoutEnabled] bit NOT NULL,
        [AccessFailedCount] int NOT NULL,
        CONSTRAINT [PK_AspNetUsers] PRIMARY KEY ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE TABLE [AspNetRoleClaims] (
        [Id] int NOT NULL IDENTITY,
        [RoleId] nvarchar(450) NOT NULL,
        [ClaimType] nvarchar(max) NULL,
        [ClaimValue] nvarchar(max) NULL,
        CONSTRAINT [PK_AspNetRoleClaims] PRIMARY KEY ([Id]),
        CONSTRAINT [FK_AspNetRoleClaims_AspNetRoles_RoleId] FOREIGN KEY ([RoleId]) REFERENCES [AspNetRoles] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE TABLE [AspNetUserClaims] (
        [Id] int NOT NULL IDENTITY,
        [UserId] nvarchar(450) NOT NULL,
        [ClaimType] nvarchar(max) NULL,
        [ClaimValue] nvarchar(max) NULL,
        CONSTRAINT [PK_AspNetUserClaims] PRIMARY KEY ([Id]),
        CONSTRAINT [FK_AspNetUserClaims_AspNetUsers_UserId] FOREIGN KEY ([UserId]) REFERENCES [AspNetUsers] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE TABLE [AspNetUserLogins] (
        [LoginProvider] nvarchar(450) NOT NULL,
        [ProviderKey] nvarchar(450) NOT NULL,
        [ProviderDisplayName] nvarchar(max) NULL,
        [UserId] nvarchar(450) NOT NULL,
        CONSTRAINT [PK_AspNetUserLogins] PRIMARY KEY ([LoginProvider], [ProviderKey]),
        CONSTRAINT [FK_AspNetUserLogins_AspNetUsers_UserId] FOREIGN KEY ([UserId]) REFERENCES [AspNetUsers] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE TABLE [AspNetUserRoles] (
        [UserId] nvarchar(450) NOT NULL,
        [RoleId] nvarchar(450) NOT NULL,
        CONSTRAINT [PK_AspNetUserRoles] PRIMARY KEY ([UserId], [RoleId]),
        CONSTRAINT [FK_AspNetUserRoles_AspNetRoles_RoleId] FOREIGN KEY ([RoleId]) REFERENCES [AspNetRoles] ([Id]) ON DELETE CASCADE,
        CONSTRAINT [FK_AspNetUserRoles_AspNetUsers_UserId] FOREIGN KEY ([UserId]) REFERENCES [AspNetUsers] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE TABLE [AspNetUserTokens] (
        [UserId] nvarchar(450) NOT NULL,
        [LoginProvider] nvarchar(450) NOT NULL,
        [Name] nvarchar(450) NOT NULL,
        [Value] nvarchar(max) NULL,
        CONSTRAINT [PK_AspNetUserTokens] PRIMARY KEY ([UserId], [LoginProvider], [Name]),
        CONSTRAINT [FK_AspNetUserTokens_AspNetUsers_UserId] FOREIGN KEY ([UserId]) REFERENCES [AspNetUsers] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE INDEX [IX_AspNetRoleClaims_RoleId] ON [AspNetRoleClaims] ([RoleId]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    EXEC(N'CREATE UNIQUE INDEX [RoleNameIndex] ON [AspNetRoles] ([NormalizedName]) WHERE [NormalizedName] IS NOT NULL');
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE INDEX [IX_AspNetUserClaims_UserId] ON [AspNetUserClaims] ([UserId]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE INDEX [IX_AspNetUserLogins_UserId] ON [AspNetUserLogins] ([UserId]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE INDEX [IX_AspNetUserRoles_RoleId] ON [AspNetUserRoles] ([RoleId]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    CREATE INDEX [EmailIndex] ON [AspNetUsers] ([NormalizedEmail]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    EXEC(N'CREATE UNIQUE INDEX [UserNameIndex] ON [AspNetUsers] ([NormalizedUserName]) WHERE [NormalizedUserName] IS NOT NULL');
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261112072413_InitialHubIdentity'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261112072413_InitialHubIdentity', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261114052133_ReportWorkspace'
)
BEGIN
    CREATE TABLE [Favorites] (
        [UserId] nvarchar(450) NOT NULL,
        [ReportId] nvarchar(64) NOT NULL,
        CONSTRAINT [PK_Favorites] PRIMARY KEY ([UserId], [ReportId]),
        CONSTRAINT [FK_Favorites_AspNetUsers_UserId] FOREIGN KEY ([UserId]) REFERENCES [AspNetUsers] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261114052133_ReportWorkspace'
)
BEGIN
    CREATE TABLE [ReportEvents] (
        [UserId] nvarchar(450) NOT NULL,
        [ReportId] nvarchar(64) NOT NULL,
        [InteractionId] uniqueidentifier NOT NULL,
        [Kind] nvarchar(20) NOT NULL,
        [At] datetimeoffset NOT NULL,
        CONSTRAINT [PK_ReportEvents] PRIMARY KEY ([UserId], [ReportId], [InteractionId], [Kind]),
        CONSTRAINT [FK_ReportEvents_AspNetUsers_UserId] FOREIGN KEY ([UserId]) REFERENCES [AspNetUsers] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261114052133_ReportWorkspace'
)
BEGIN
    CREATE INDEX [IX_ReportEvents_At] ON [ReportEvents] ([At]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261114052133_ReportWorkspace'
)
BEGIN
    CREATE INDEX [IX_ReportEvents_UserId_At] ON [ReportEvents] ([UserId], [At]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261114052133_ReportWorkspace'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261114052133_ReportWorkspace', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261117181214_ReportCredentials'
)
BEGIN
    CREATE TABLE [ReportCredentials] (
        [ConnectionId] nvarchar(16) NOT NULL,
        [Source] nvarchar(256) NOT NULL,
        [Database] nvarchar(256) NOT NULL,
        [Provider] nvarchar(128) NOT NULL,
        [Login] nvarchar(128) NOT NULL,
        [ProtectedPassword] nvarchar(max) NOT NULL,
        [UpdatedAt] datetimeoffset NOT NULL,
        [UpdatedBy] nvarchar(450) NOT NULL,
        CONSTRAINT [PK_ReportCredentials] PRIMARY KEY ([ConnectionId])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261117181214_ReportCredentials'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261117181214_ReportCredentials', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118074609_Departments'
)
BEGIN
    CREATE TABLE [Departments] (
        [Id] uniqueidentifier NOT NULL,
        [Name] nvarchar(100) NOT NULL,
        [Description] nvarchar(300) NULL,
        [CreatedAt] datetimeoffset NOT NULL,
        CONSTRAINT [PK_Departments] PRIMARY KEY ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118074609_Departments'
)
BEGIN
    CREATE TABLE [UserProfiles] (
        [UserId] nvarchar(450) NOT NULL,
        [FullName] nvarchar(200) NOT NULL,
        [DepartmentId] uniqueidentifier NULL,
        CONSTRAINT [PK_UserProfiles] PRIMARY KEY ([UserId]),
        CONSTRAINT [FK_UserProfiles_AspNetUsers_UserId] FOREIGN KEY ([UserId]) REFERENCES [AspNetUsers] ([Id]) ON DELETE CASCADE,
        CONSTRAINT [FK_UserProfiles_Departments_DepartmentId] FOREIGN KEY ([DepartmentId]) REFERENCES [Departments] ([Id]) ON DELETE NO ACTION
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118074609_Departments'
)
BEGIN
    IF EXISTS (SELECT * FROM [sys].[identity_columns] WHERE [name] IN (N'Id', N'CreatedAt', N'Description', N'Name') AND [object_id] = OBJECT_ID(N'[Departments]'))
        SET IDENTITY_INSERT [Departments] ON;
    EXEC(N'INSERT INTO [Departments] ([Id], [CreatedAt], [Description], [Name])
    VALUES (''d3a1e0f0-0000-4000-8000-000000000001'', ''2026-11-18T00:00:00.0000000+00:00'', N''Plant leadership and general management.'', N''Management''),
    (''d3a1e0f0-0000-4000-8000-000000000002'', ''2026-11-18T00:00:00.0000000+00:00'', N''Enquiries, orders, artwork approvals and customer communication.'', N''Sales & Customer Service''),
    (''d3a1e0f0-0000-4000-8000-000000000003'', ''2026-11-18T00:00:00.0000000+00:00'', N''Job planning, scheduling and machine loading.'', N''Planning & Production Control''),
    (''d3a1e0f0-0000-4000-8000-000000000004'', ''2026-11-18T00:00:00.0000000+00:00'', N''Artwork, colour separation, plates and gravure cylinders.'', N''Pre-press & Cylinders''),
    (''d3a1e0f0-0000-4000-8000-000000000005'', ''2026-11-18T00:00:00.0000000+00:00'', N''Blown and cast film extrusion.'', N''Extrusion''),
    (''d3a1e0f0-0000-4000-8000-000000000006'', ''2026-11-18T00:00:00.0000000+00:00'', N''Rotogravure and flexographic printing.'', N''Printing''),
    (''d3a1e0f0-0000-4000-8000-000000000007'', ''2026-11-18T00:00:00.0000000+00:00'', N''Solvent-based and solventless lamination.'', N''Lamination''),
    (''d3a1e0f0-0000-4000-8000-000000000008'', ''2026-11-18T00:00:00.0000000+00:00'', N''Slitting, rewinding and roll finishing.'', N''Slitting & Rewinding''),
    (''d3a1e0f0-0000-4000-8000-000000000009'', ''2026-11-18T00:00:00.0000000+00:00'', N''Pouch, bag and sleeve conversion.'', N''Pouching & Bag Making''),
    (''d3a1e0f0-0000-4000-8000-000000000010'', ''2026-11-18T00:00:00.0000000+00:00'', N''Incoming, in-process and final inspection; lab testing.'', N''Quality Assurance''),
    (''d3a1e0f0-0000-4000-8000-000000000011'', ''2026-11-18T00:00:00.0000000+00:00'', N''Raw materials, inks, adhesives, WIP and finished goods.'', N''Stores & Inventory''),
    (''d3a1e0f0-0000-4000-8000-000000000012'', ''2026-11-18T00:00:00.0000000+00:00'', N''Packing, labelling and shipments.'', N''Dispatch & Logistics''),
    (''d3a1e0f0-0000-4000-8000-000000000013'', ''2026-11-18T00:00:00.0000000+00:00'', N''Procurement of substrates, inks, adhesives and spares.'', N''Purchase''),
    (''d3a1e0f0-0000-4000-8000-000000000014'', ''2026-11-18T00:00:00.0000000+00:00'', N''Machine maintenance, utilities and engineering.'', N''Maintenance & Utilities''),
    (''d3a1e0f0-0000-4000-8000-000000000015'', ''2026-11-18T00:00:00.0000000+00:00'', N''Costing, billing and accounts.'', N''Accounts & Finance''),
    (''d3a1e0f0-0000-4000-8000-000000000016'', ''2026-11-18T00:00:00.0000000+00:00'', N''People, payroll and plant administration.'', N''HR & Administration''),
    (''d3a1e0f0-0000-4000-8000-000000000017'', ''2026-11-18T00:00:00.0000000+00:00'', N''ERP, reports and IT infrastructure.'', N''IT & Systems'')');
    IF EXISTS (SELECT * FROM [sys].[identity_columns] WHERE [name] IN (N'Id', N'CreatedAt', N'Description', N'Name') AND [object_id] = OBJECT_ID(N'[Departments]'))
        SET IDENTITY_INSERT [Departments] OFF;
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118074609_Departments'
)
BEGIN
    CREATE UNIQUE INDEX [IX_Departments_Name] ON [Departments] ([Name]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118074609_Departments'
)
BEGIN
    CREATE INDEX [IX_UserProfiles_DepartmentId] ON [UserProfiles] ([DepartmentId]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118074609_Departments'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261118074609_Departments', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118093903_DepartmentReports'
)
BEGIN
    CREATE TABLE [DepartmentReports] (
        [DepartmentId] uniqueidentifier NOT NULL,
        [ReportId] nvarchar(64) NOT NULL,
        [AssignedAt] datetimeoffset NOT NULL,
        [AssignedBy] nvarchar(450) NOT NULL,
        CONSTRAINT [PK_DepartmentReports] PRIMARY KEY ([DepartmentId], [ReportId]),
        CONSTRAINT [FK_DepartmentReports_Departments_DepartmentId] FOREIGN KEY ([DepartmentId]) REFERENCES [Departments] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118093903_DepartmentReports'
)
BEGIN
    IF NOT EXISTS (SELECT 1 FROM [Departments] WHERE [Name] = N'Estimation')
        INSERT INTO [Departments] ([Id], [CreatedAt], [Description], [Name])
        VALUES ('d3a1e0f0-0000-4000-8000-000000000018', '2026-11-18T00:00:00.0000000+00:00',
            N'Job costing, quotations and material estimates.', N'Estimation');
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118093903_DepartmentReports'
)
BEGIN
    CREATE INDEX [IX_DepartmentReports_ReportId] ON [DepartmentReports] ([ReportId]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118093903_DepartmentReports'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261118093903_DepartmentReports', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118100719_UserPreferences'
)
BEGIN
    ALTER TABLE [UserProfiles] ADD [Density] nvarchar(16) NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118100719_UserPreferences'
)
BEGIN
    ALTER TABLE [UserProfiles] ADD [PreferredView] nvarchar(16) NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261118100719_UserPreferences'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261118100719_UserPreferences', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261119112002_Organization'
)
BEGIN
    CREATE TABLE [Organization] (
        [Id] int NOT NULL,
        [Name] nvarchar(100) NULL,
        [Logo] varbinary(max) NULL,
        [LogoContentType] nvarchar(32) NULL,
        [UpdatedAt] datetimeoffset NOT NULL,
        [UpdatedBy] nvarchar(450) NULL,
        CONSTRAINT [PK_Organization] PRIMARY KEY ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261119112002_Organization'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261119112002_Organization', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261220163851_ReportTitles'
)
BEGIN
    CREATE TABLE [ReportTitles] (
        [ReportId] nvarchar(64) NOT NULL,
        [Title] nvarchar(120) NOT NULL,
        [UpdatedAt] datetimeoffset NOT NULL,
        [UpdatedBy] nvarchar(450) NULL,
        CONSTRAINT [PK_ReportTitles] PRIMARY KEY ([ReportId])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261220163851_ReportTitles'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261220163851_ReportTitles', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226092213_AdminSessions'
)
BEGIN
    ALTER TABLE [UserProfiles] ADD [CreatedAt] datetimeoffset NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226092213_AdminSessions'
)
BEGIN
    CREATE TABLE [AuditEvents] (
        [Id] bigint NOT NULL IDENTITY,
        [At] datetimeoffset NOT NULL,
        [Kind] nvarchar(40) NOT NULL,
        [ActorId] nvarchar(450) NULL,
        [ActorName] nvarchar(256) NULL,
        [TargetType] nvarchar(20) NULL,
        [TargetId] nvarchar(450) NULL,
        [TargetName] nvarchar(256) NULL,
        [Detail] nvarchar(1000) NULL,
        [IpAddress] nvarchar(45) NULL,
        [SessionId] uniqueidentifier NULL,
        CONSTRAINT [PK_AuditEvents] PRIMARY KEY ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226092213_AdminSessions'
)
BEGIN
    CREATE TABLE [UserSessions] (
        [Id] uniqueidentifier NOT NULL,
        [UserId] nvarchar(450) NOT NULL,
        [CreatedAt] datetimeoffset NOT NULL,
        [LastSeenAt] datetimeoffset NOT NULL,
        [LastActiveAt] datetimeoffset NOT NULL,
        [ExpiresAt] datetimeoffset NOT NULL,
        [EndedAt] datetimeoffset NULL,
        [EndReason] nvarchar(20) NULL,
        [EndedBy] nvarchar(450) NULL,
        [IpAddress] nvarchar(45) NULL,
        [Browser] nvarchar(40) NULL,
        [Platform] nvarchar(40) NULL,
        [Device] nvarchar(20) NULL,
        CONSTRAINT [PK_UserSessions] PRIMARY KEY ([Id]),
        CONSTRAINT [FK_UserSessions_AspNetUsers_UserId] FOREIGN KEY ([UserId]) REFERENCES [AspNetUsers] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226092213_AdminSessions'
)
BEGIN
    CREATE INDEX [IX_AuditEvents_ActorId_At] ON [AuditEvents] ([ActorId], [At]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226092213_AdminSessions'
)
BEGIN
    CREATE INDEX [IX_AuditEvents_At] ON [AuditEvents] ([At]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226092213_AdminSessions'
)
BEGIN
    CREATE INDEX [IX_AuditEvents_Kind_At] ON [AuditEvents] ([Kind], [At]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226092213_AdminSessions'
)
BEGIN
    CREATE INDEX [IX_AuditEvents_TargetId_At] ON [AuditEvents] ([TargetId], [At]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226092213_AdminSessions'
)
BEGIN
    CREATE INDEX [IX_UserSessions_ExpiresAt] ON [UserSessions] ([ExpiresAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226092213_AdminSessions'
)
BEGIN
    CREATE INDEX [IX_UserSessions_UserId_CreatedAt] ON [UserSessions] ([UserId], [CreatedAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226092213_AdminSessions'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261226092213_AdminSessions', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226095402_AdminSecurity'
)
BEGIN
    ALTER TABLE [UserProfiles] ADD [Restricted] bit NOT NULL DEFAULT CAST(0 AS bit);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226095402_AdminSecurity'
)
BEGIN
    ALTER TABLE [UserProfiles] ADD [RestrictedReason] nvarchar(200) NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226095402_AdminSecurity'
)
BEGIN
    ALTER TABLE [UserProfiles] ADD [SuspendedReason] nvarchar(200) NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226095402_AdminSecurity'
)
BEGIN
    ALTER TABLE [UserProfiles] ADD [SuspendedUntil] datetimeoffset NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226095402_AdminSecurity'
)
BEGIN
    CREATE TABLE [AdminAlerts] (
        [Id] bigint NOT NULL IDENTITY,
        [Kind] nvarchar(40) NOT NULL,
        [Subject] nvarchar(100) NOT NULL,
        [SubjectName] nvarchar(256) NULL,
        [Detail] nvarchar(300) NULL,
        [FirstAt] datetimeoffset NOT NULL,
        [LastAt] datetimeoffset NOT NULL,
        [Count] int NOT NULL,
        [ReviewedAt] datetimeoffset NULL,
        [ReviewedBy] nvarchar(450) NULL,
        [ReviewedByName] nvarchar(256) NULL,
        CONSTRAINT [PK_AdminAlerts] PRIMARY KEY ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226095402_AdminSecurity'
)
BEGIN
    IF EXISTS (SELECT * FROM [sys].[identity_columns] WHERE [name] IN (N'Id', N'ConcurrencyStamp', N'Name', N'NormalizedName') AND [object_id] = OBJECT_ID(N'[AspNetRoles]'))
        SET IDENTITY_INSERT [AspNetRoles] ON;
    EXEC(N'INSERT INTO [AspNetRoles] ([Id], [ConcurrencyStamp], [Name], [NormalizedName])
    VALUES (N''7b6f1c52-0000-4000-8000-000000000001'', N''7b6f1c52-0000-4000-8000-000000000001'', N''User manager'', N''USER MANAGER''),
    (N''7b6f1c52-0000-4000-8000-000000000002'', N''7b6f1c52-0000-4000-8000-000000000002'', N''Auditor'', N''AUDITOR'')');
    IF EXISTS (SELECT * FROM [sys].[identity_columns] WHERE [name] IN (N'Id', N'ConcurrencyStamp', N'Name', N'NormalizedName') AND [object_id] = OBJECT_ID(N'[AspNetRoles]'))
        SET IDENTITY_INSERT [AspNetRoles] OFF;
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226095402_AdminSecurity'
)
BEGIN
    CREATE INDEX [IX_AdminAlerts_Kind_Subject] ON [AdminAlerts] ([Kind], [Subject]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226095402_AdminSecurity'
)
BEGIN
    CREATE INDEX [IX_AdminAlerts_ReviewedAt_LastAt] ON [AdminAlerts] ([ReviewedAt], [LastAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226095402_AdminSecurity'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261226095402_AdminSecurity', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226142931_SavedParameterSets'
)
BEGIN
    ALTER TABLE [ReportEvents] ADD [Milliseconds] int NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226142931_SavedParameterSets'
)
BEGIN
    ALTER TABLE [ReportEvents] ADD [Reason] nvarchar(40) NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226142931_SavedParameterSets'
)
BEGIN
    CREATE TABLE [SavedSets] (
        [Id] uniqueidentifier NOT NULL,
        [UserId] nvarchar(450) NOT NULL,
        [ReportId] nvarchar(64) NOT NULL,
        [Name] nvarchar(60) NOT NULL,
        [Values] nvarchar(max) NOT NULL,
        [Shared] bit NOT NULL,
        [UpdatedAt] datetimeoffset NOT NULL,
        CONSTRAINT [PK_SavedSets] PRIMARY KEY ([Id]),
        CONSTRAINT [FK_SavedSets_AspNetUsers_UserId] FOREIGN KEY ([UserId]) REFERENCES [AspNetUsers] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226142931_SavedParameterSets'
)
BEGIN
    CREATE INDEX [IX_SavedSets_ReportId] ON [SavedSets] ([ReportId]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226142931_SavedParameterSets'
)
BEGIN
    CREATE UNIQUE INDEX [IX_SavedSets_UserId_ReportId_Name] ON [SavedSets] ([UserId], [ReportId], [Name]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226142931_SavedParameterSets'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261226142931_SavedParameterSets', N'10.0.14');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226150104_ScheduledReports'
)
BEGIN
    CREATE TABLE [Schedules] (
        [Id] uniqueidentifier NOT NULL,
        [UserId] nvarchar(450) NOT NULL,
        [ReportId] nvarchar(64) NOT NULL,
        [Values] nvarchar(max) NOT NULL,
        [Frequency] nvarchar(10) NOT NULL,
        [Day] int NOT NULL,
        [Minutes] int NOT NULL,
        [TimeZone] nvarchar(64) NOT NULL,
        [NextRunAt] datetimeoffset NOT NULL,
        [CreatedAt] datetimeoffset NOT NULL,
        CONSTRAINT [PK_Schedules] PRIMARY KEY ([Id]),
        CONSTRAINT [FK_Schedules_AspNetUsers_UserId] FOREIGN KEY ([UserId]) REFERENCES [AspNetUsers] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226150104_ScheduledReports'
)
BEGIN
    CREATE TABLE [ScheduledRuns] (
        [Id] uniqueidentifier NOT NULL,
        [ScheduleId] uniqueidentifier NOT NULL,
        [DueAt] datetimeoffset NOT NULL,
        [NotBefore] datetimeoffset NOT NULL,
        [Status] nvarchar(10) NOT NULL,
        [Attempts] int NOT NULL,
        [StartedAt] datetimeoffset NULL,
        [FinishedAt] datetimeoffset NULL,
        [Reason] nvarchar(40) NULL,
        [Values] nvarchar(max) NULL,
        [OpenedAt] datetimeoffset NULL,
        CONSTRAINT [PK_ScheduledRuns] PRIMARY KEY ([Id]),
        CONSTRAINT [FK_ScheduledRuns_Schedules_ScheduleId] FOREIGN KEY ([ScheduleId]) REFERENCES [Schedules] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226150104_ScheduledReports'
)
BEGIN
    CREATE TABLE [ScheduledFiles] (
        [RunId] uniqueidentifier NOT NULL,
        [Content] varbinary(max) NOT NULL,
        CONSTRAINT [PK_ScheduledFiles] PRIMARY KEY ([RunId]),
        CONSTRAINT [FK_ScheduledFiles_ScheduledRuns_RunId] FOREIGN KEY ([RunId]) REFERENCES [ScheduledRuns] ([Id]) ON DELETE CASCADE
    );
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226150104_ScheduledReports'
)
BEGIN
    CREATE INDEX [IX_ScheduledRuns_DueAt] ON [ScheduledRuns] ([DueAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226150104_ScheduledReports'
)
BEGIN
    CREATE INDEX [IX_ScheduledRuns_ScheduleId_DueAt] ON [ScheduledRuns] ([ScheduleId], [DueAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226150104_ScheduledReports'
)
BEGIN
    CREATE INDEX [IX_ScheduledRuns_Status_NotBefore] ON [ScheduledRuns] ([Status], [NotBefore]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226150104_ScheduledReports'
)
BEGIN
    CREATE INDEX [IX_Schedules_NextRunAt] ON [Schedules] ([NextRunAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226150104_ScheduledReports'
)
BEGIN
    CREATE INDEX [IX_Schedules_UserId] ON [Schedules] ([UserId]);
END;

IF NOT EXISTS (
    SELECT * FROM [__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261226150104_ScheduledReports'
)
BEGIN
    INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261226150104_ScheduledReports', N'10.0.14');
END;

COMMIT;
GO

