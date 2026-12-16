-- Apply after custom-recurrence-schema.sql to each environment before deploying.
-- Retired occurrences retain their billing snapshots and are not user-skipped visits.
IF @@TRANCOUNT <> 0 THROW 51350, 'Run this migration with no open transaction.', 1;
SET XACT_ABORT ON;
BEGIN TRY
    BEGIN TRANSACTION;
    IF COL_LENGTH(N'dbo.ServiceVisits', N'RecurrenceDate') IS NULL
        THROW 51351, 'Apply recurring-field-planning-schema.sql first.', 1;
    IF COL_LENGTH(N'dbo.Projects', N'RecurrencePlan') IS NULL
        THROW 51352, 'Apply custom-recurrence-schema.sql first.', 1;
    IF COL_LENGTH(N'dbo.ServiceVisits', N'RecurrenceRetired') IS NULL
        ALTER TABLE dbo.ServiceVisits ADD RecurrenceRetired bit NOT NULL
            CONSTRAINT DF_ServiceVisits_RecurrenceRetired DEFAULT (0) WITH VALUES;
    IF OBJECT_ID(N'dbo.CK_ServiceVisits_RecurrenceRetired', N'C') IS NULL
        EXEC(N'ALTER TABLE dbo.ServiceVisits WITH CHECK ADD CONSTRAINT CK_ServiceVisits_RecurrenceRetired
            CHECK (RecurrenceRetired = 0 OR (Status = ''Skipped'' AND RecurrenceDate IS NOT NULL));');
    ALTER TABLE dbo.ServiceVisits WITH CHECK CHECK CONSTRAINT CK_ServiceVisits_RecurrenceRetired;
    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;

SELECT DB_NAME() AS DatabaseName,
    COL_LENGTH(N'dbo.ServiceVisits', N'RecurrenceRetired') AS RetiredColumnBytes,
    @@TRANCOUNT AS OpenTransactions;
