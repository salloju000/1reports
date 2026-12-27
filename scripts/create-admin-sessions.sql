-- Run in SSMS as a DBA on the Hub SQL instance (server WIN-4IIIIVPF045), AFTER create-report-titles.sql and
-- BEFORE deploying the release: the new version cannot sign anyone in without these tables.
-- Adds dbo.UserSessions (who is signed in, and on what), dbo.AuditEvents (the audit log) and the date an account
-- was added (dbo.UserProfiles.CreatedAt; empty for the accounts there are now).
-- Then grants the 1Reports app pool what it needs. The audit log is add-only: the app may read and add events but
-- never change or delete them. scripts/purge-admin-history.sql removes old rows.
-- Safe to run more than once. Generated from migration 20261226092213_AdminSessions.
USE [testIdentity];
GO

SET XACT_ABORT ON;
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

DECLARE @user sysname = (
    SELECT dp.name
    FROM sys.database_principals AS dp
    JOIN sys.server_principals AS sp ON sp.sid = dp.sid
    WHERE sp.name = N'IIS APPPOOL\1Reports');
IF @user IS NULL
    THROW 50000, 'IIS APPPOOL\1Reports has no user in testIdentity.', 1;

DECLARE @sql nvarchar(max) =
    N'GRANT SELECT, INSERT, UPDATE ON dbo.UserSessions TO ' + QUOTENAME(@user) + N';' +
    N'GRANT SELECT, INSERT ON dbo.AuditEvents TO ' + QUOTENAME(@user) + N';' +
    N'DENY UPDATE, DELETE ON dbo.AuditEvents TO ' + QUOTENAME(@user) + N';';
EXEC (@sql);
SELECT @user AS granted_to;

-- Verify as the app pool identity: allowed must equal expected in every row.
EXECUTE AS LOGIN = N'IIS APPPOOL\1Reports';
SELECT object_name, permission_name, expected,
       HAS_PERMS_BY_NAME(object_name, 'OBJECT', permission_name) AS allowed
FROM (VALUES
    ('dbo.UserSessions', 'SELECT', 1),
    ('dbo.UserSessions', 'INSERT', 1),
    ('dbo.UserSessions', 'UPDATE', 1),
    ('dbo.AuditEvents', 'SELECT', 1),
    ('dbo.AuditEvents', 'INSERT', 1),
    ('dbo.AuditEvents', 'UPDATE', 0),
    ('dbo.AuditEvents', 'DELETE', 0),
    ('dbo.UserProfiles', 'SELECT', 1),
    ('dbo.UserProfiles', 'UPDATE', 1)
) AS required(object_name, permission_name, expected);
REVERT;
