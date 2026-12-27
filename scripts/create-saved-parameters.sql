-- Run in SSMS as a DBA on the Hub SQL instance (server WIN-4IIIIVPF045), AFTER create-admin-security.sql and
-- BEFORE deploying the release: the new version cannot open or run reports without these.
-- The version that is live now keeps working after this has run.
-- Adds dbo.SavedSets (parameters people save for a report) and two columns on dbo.ReportEvents: how long a run
-- took and, when it failed, why.
-- Then grants the 1Reports app pool what it needs on the new table and records the migration.
-- Safe to run more than once. Generated from migration 20261226142931_SavedParameterSets.
USE [testIdentity];
GO

SET XACT_ABORT ON;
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

DECLARE @user sysname = (
    SELECT dp.name
    FROM sys.database_principals AS dp
    JOIN sys.server_principals AS sp ON sp.sid = dp.sid
    WHERE sp.name = N'IIS APPPOOL\1Reports');
IF @user IS NULL
    THROW 50000, 'IIS APPPOOL\1Reports has no user in testIdentity.', 1;

DECLARE @sql nvarchar(max) =
    N'GRANT SELECT, INSERT, UPDATE, DELETE ON dbo.SavedSets TO ' + QUOTENAME(@user) + N';';
EXEC (@sql);
SELECT @user AS granted_to;

-- Verify as the app pool identity: every row should say allowed = 1.
EXECUTE AS LOGIN = N'IIS APPPOOL\1Reports';
SELECT object_name, permission_name,
       HAS_PERMS_BY_NAME(object_name, 'OBJECT', permission_name) AS allowed
FROM (VALUES
    ('dbo.SavedSets', 'SELECT'),
    ('dbo.SavedSets', 'INSERT'),
    ('dbo.SavedSets', 'UPDATE'),
    ('dbo.SavedSets', 'DELETE'),
    ('dbo.ReportEvents', 'SELECT'),
    ('dbo.ReportEvents', 'INSERT')
) AS required(object_name, permission_name);
REVERT;
