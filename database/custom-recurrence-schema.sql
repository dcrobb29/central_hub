-- Apply separately to local and Azure before deploying custom recurrence.
-- Requires the existing recurring-field-planning schema. No dates/visits are rewritten.
IF @@TRANCOUNT <> 0 THROW 51340, 'Run this migration with no open transaction.', 1;
SET XACT_ABORT ON;
BEGIN TRY
    BEGIN TRANSACTION;
    IF COL_LENGTH(N'dbo.ServiceVisits',N'RecurrenceDate') IS NULL
        THROW 51342, 'Apply recurring-field-planning-schema.sql first.', 1;
    IF COL_LENGTH(N'dbo.Estimates',N'RecurrencePlan') IS NULL
        ALTER TABLE dbo.Estimates ADD RecurrencePlan nvarchar(max) NULL;
    IF COL_LENGTH(N'dbo.Projects',N'RecurrencePlan') IS NULL
        ALTER TABLE dbo.Projects ADD RecurrencePlan nvarchar(max) NULL;

    IF OBJECT_ID(N'dbo.CK_Estimates_RecurrenceFrequency',N'C') IS NOT NULL
        ALTER TABLE dbo.Estimates DROP CONSTRAINT CK_Estimates_RecurrenceFrequency;
    IF OBJECT_ID(N'dbo.CK_Projects_RecurrenceFrequency',N'C') IS NOT NULL
        ALTER TABLE dbo.Projects DROP CONSTRAINT CK_Projects_RecurrenceFrequency;
    ALTER TABLE dbo.Estimates WITH CHECK ADD CONSTRAINT CK_Estimates_RecurrenceFrequency
        CHECK (RecurrenceFrequency IS NULL OR RecurrenceFrequency IN ('Weekly','Biweekly','Monthly','Quarterly','SemiAnnually','Annually','Custom'));
    ALTER TABLE dbo.Projects WITH CHECK ADD CONSTRAINT CK_Projects_RecurrenceFrequency
        CHECK (RecurrenceFrequency IS NULL OR RecurrenceFrequency IN ('Weekly','Biweekly','Monthly','Quarterly','SemiAnnually','Annually','Custom'));

    IF OBJECT_ID(N'dbo.CK_Estimates_RecurrencePlan',N'C') IS NULL
        EXEC(N'ALTER TABLE dbo.Estimates WITH CHECK ADD CONSTRAINT CK_Estimates_RecurrencePlan
            CHECK ((RecurrencePlan IS NULL OR ISJSON(RecurrencePlan)=1)
              AND (RecurrenceFrequency<>''Custom'' OR RecurrencePlan IS NOT NULL));');
    IF OBJECT_ID(N'dbo.CK_Projects_RecurrencePlan',N'C') IS NULL
        EXEC(N'ALTER TABLE dbo.Projects WITH CHECK ADD CONSTRAINT CK_Projects_RecurrencePlan
            CHECK ((RecurrencePlan IS NULL OR ISJSON(RecurrencePlan)=1)
              AND (RecurrenceFrequency<>''Custom'' OR RecurrencePlan IS NOT NULL));');
    EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_Projects_CompletedRecurrenceReadOnly ON dbo.Projects AFTER UPDATE AS
        BEGIN
            SET NOCOUNT ON;
            IF EXISTS (
                SELECT 1 FROM inserted i JOIN deleted d ON d.ProjectID=i.ProjectID
                WHERE d.ProjectStatus=''Complete'' AND ISNULL(i.RecurrencePlan,N'''')<>ISNULL(d.RecurrencePlan,N'''')
            ) THROW 51343, ''Completed project recurrence is read-only.'', 1;
        END;');
    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;

SELECT COL_LENGTH(N'dbo.Estimates',N'RecurrencePlan') AS EstimatePlanBytes,
    COL_LENGTH(N'dbo.Projects',N'RecurrencePlan') AS ProjectPlanBytes,
    @@TRANCOUNT AS OpenTransactions;
