-- Run in the migrated Hub identity database under its maintenance identity (the app itself may not delete audit
-- events). Keeps sessions for 90 days, and the audit log and reviewed alerts for a year. Alerts nobody has reviewed
-- stay until someone does.
SET NOCOUNT ON;

IF OBJECT_ID(N'dbo.AuditEvents', N'U') IS NULL OR OBJECT_ID(N'dbo.UserSessions', N'U') IS NULL
    THROW 50000, 'Select the migrated Hub identity database before running this task.', 1;

DECLARE @sessions datetimeoffset = DATEADD(day, -90, SYSUTCDATETIME());
DECLARE @events datetimeoffset = DATEADD(year, -1, SYSUTCDATETIME());
DECLARE @deleted int = 1;

WHILE @deleted > 0
BEGIN
    DELETE TOP (1000) FROM dbo.UserSessions WHERE [ExpiresAt] < @sessions;
    SET @deleted = @@ROWCOUNT;
END;

SET @deleted = 1;
WHILE @deleted > 0
BEGIN
    DELETE TOP (1000) FROM dbo.AuditEvents WHERE [At] < @events;
    SET @deleted = @@ROWCOUNT;
END;

IF OBJECT_ID(N'dbo.AdminAlerts', N'U') IS NOT NULL
    DELETE FROM dbo.AdminAlerts WHERE [ReviewedAt] < @events;
