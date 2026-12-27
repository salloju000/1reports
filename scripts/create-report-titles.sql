-- Run in SSMS as a DBA on the Hub SQL instance (server WIN-4IIIIVPF045), AFTER create-organization.sql.
-- Adds dbo.ReportTitles: the titles administrators give reports (shown instead of the .rpt file name; the
-- files themselves are never renamed). One row per renamed report; removing the row shows the file name again.
-- Then grants the 1Reports app pool what it needs on the new table and records the migration.
-- Safe to run more than once. Generated from migration 20261220163851_ReportTitles.
USE [testIdentity];
GO

SET XACT_ABORT ON;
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

DECLARE @user sysname = (
    SELECT dp.name
    FROM sys.database_principals AS dp
    JOIN sys.server_principals AS sp ON sp.sid = dp.sid
    WHERE sp.name = N'IIS APPPOOL\1Reports');
IF @user IS NULL
    THROW 50000, 'IIS APPPOOL\1Reports has no user in testIdentity.', 1;

DECLARE @sql nvarchar(max) =
    N'GRANT SELECT, INSERT, UPDATE, DELETE ON dbo.ReportTitles TO ' + QUOTENAME(@user) + N';';
EXEC (@sql);
SELECT @user AS granted_to;

-- Verify as the app pool identity: every row should say allowed = 1.
EXECUTE AS LOGIN = N'IIS APPPOOL\1Reports';
SELECT object_name, permission_name,
       HAS_PERMS_BY_NAME(object_name, 'OBJECT', permission_name) AS allowed
FROM (VALUES
    ('dbo.ReportTitles', 'SELECT'),
    ('dbo.ReportTitles', 'INSERT'),
    ('dbo.ReportTitles', 'UPDATE'),
    ('dbo.ReportTitles', 'DELETE'),
    ('dbo.ReportEvents', 'SELECT'),
    ('dbo.UserProfiles', 'SELECT')
) AS required(object_name, permission_name);
REVERT;
