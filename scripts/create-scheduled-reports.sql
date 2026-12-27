-- Run in SSMS as a DBA on the Hub SQL instance (server WIN-4IIIIVPF045), AFTER create-saved-parameters.sql and
-- BEFORE deploying the release: the Scheduled page of the new version needs these.
-- The version that is live now keeps working after this has run.
-- Adds dbo.Schedules (which report to make for whom, and when), dbo.ScheduledRuns (each report made) and
-- dbo.ScheduledFiles (its PDF, kept for 30 days).
-- Then grants the 1Reports app pool what it needs on the new tables and records the migration.
-- Safe to run more than once. Generated from migration 20261226150104_ScheduledReports.
USE [testIdentity];
GO

SET XACT_ABORT ON;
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

DECLARE @user sysname = (
    SELECT dp.name
    FROM sys.database_principals AS dp
    JOIN sys.server_principals AS sp ON sp.sid = dp.sid
    WHERE sp.name = N'IIS APPPOOL\1Reports');
IF @user IS NULL
    THROW 50000, 'IIS APPPOOL\1Reports has no user in testIdentity.', 1;

DECLARE @sql nvarchar(max) =
    N'GRANT SELECT, INSERT, UPDATE, DELETE ON dbo.Schedules TO ' + QUOTENAME(@user) + N';' +
    N'GRANT SELECT, INSERT, UPDATE, DELETE ON dbo.ScheduledRuns TO ' + QUOTENAME(@user) + N';' +
    -- A PDF goes when its run does, so the app never changes or deletes one itself.
    N'GRANT SELECT, INSERT ON dbo.ScheduledFiles TO ' + QUOTENAME(@user) + N';';
EXEC (@sql);
SELECT @user AS granted_to;

-- Verify as the app pool identity: every row should say allowed = 1.
EXECUTE AS LOGIN = N'IIS APPPOOL\1Reports';
SELECT object_name, permission_name,
       HAS_PERMS_BY_NAME(object_name, 'OBJECT', permission_name) AS allowed
FROM (VALUES
    ('dbo.Schedules', 'SELECT'),
    ('dbo.Schedules', 'INSERT'),
    ('dbo.Schedules', 'UPDATE'),
    ('dbo.Schedules', 'DELETE'),
    ('dbo.ScheduledRuns', 'SELECT'),
    ('dbo.ScheduledRuns', 'INSERT'),
    ('dbo.ScheduledRuns', 'UPDATE'),
    ('dbo.ScheduledRuns', 'DELETE'),
    ('dbo.ScheduledFiles', 'SELECT'),
    ('dbo.ScheduledFiles', 'INSERT')
) AS required(object_name, permission_name);
REVERT;
