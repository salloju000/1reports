-- Run in SSMS as a DBA on the Hub SQL instance (server WIN-4IIIIVPF045), AFTER create-admin-sessions.sql and
-- BEFORE deploying the release: the new version cannot sign anyone in without these columns.
-- The version that is live now keeps working after this has run.
-- Adds what suspending and restricting an account need (dbo.UserProfiles), dbo.AdminAlerts (the alerts behind the
-- bell) and the roles User manager and Auditor.
-- Then grants the 1Reports app pool what it needs, including giving and removing roles from the Users page.
-- Safe to run more than once. Generated from migration 20261226095402_AdminSecurity.
USE [testIdentity];
GO

SET XACT_ABORT ON;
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
    -- Skips a role that is already there under the same name.
    INSERT INTO [AspNetRoles] ([Id], [ConcurrencyStamp], [Name], [NormalizedName])
    SELECT added.Id, added.Id, added.Name, added.NormalizedName
    FROM (VALUES
        (N'7b6f1c52-0000-4000-8000-000000000001', N'User manager', N'USER MANAGER'),
        (N'7b6f1c52-0000-4000-8000-000000000002', N'Auditor', N'AUDITOR')
    ) AS added(Id, Name, NormalizedName)
    WHERE NOT EXISTS (SELECT 1 FROM [AspNetRoles] AS held WHERE held.[NormalizedName] = added.NormalizedName);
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

DECLARE @user sysname = (
    SELECT dp.name
    FROM sys.database_principals AS dp
    JOIN sys.server_principals AS sp ON sp.sid = dp.sid
    WHERE sp.name = N'IIS APPPOOL\1Reports');
IF @user IS NULL
    THROW 50000, 'IIS APPPOOL\1Reports has no user in testIdentity.', 1;

DECLARE @sql nvarchar(max) =
    N'GRANT SELECT, INSERT, UPDATE ON dbo.AdminAlerts TO ' + QUOTENAME(@user) + N';' +
    -- A person's role is one row here: added or removed, never changed.
    N'GRANT SELECT, INSERT, DELETE ON dbo.AspNetUserRoles TO ' + QUOTENAME(@user) + N';' +
    N'GRANT SELECT ON dbo.AspNetRoles TO ' + QUOTENAME(@user) + N';';
EXEC (@sql);
SELECT @user AS granted_to;

-- Both roles must be listed, next to Administrator.
SELECT Name AS role_name FROM dbo.AspNetRoles ORDER BY Name;

-- Verify as the app pool identity: allowed must equal expected in every row.
EXECUTE AS LOGIN = N'IIS APPPOOL\1Reports';
SELECT object_name, permission_name, expected,
       HAS_PERMS_BY_NAME(object_name, 'OBJECT', permission_name) AS allowed
FROM (VALUES
    ('dbo.AdminAlerts', 'SELECT', 1),
    ('dbo.AdminAlerts', 'INSERT', 1),
    ('dbo.AdminAlerts', 'UPDATE', 1),
    ('dbo.AspNetRoles', 'SELECT', 1),
    ('dbo.AspNetUserRoles', 'SELECT', 1),
    ('dbo.AspNetUserRoles', 'INSERT', 1),
    ('dbo.AspNetUserRoles', 'DELETE', 1),
    ('dbo.UserProfiles', 'UPDATE', 1),
    ('dbo.AuditEvents', 'UPDATE', 0),
    ('dbo.AuditEvents', 'DELETE', 0)
) AS required(object_name, permission_name, expected);
REVERT;
