-- Read-only verification after custom-recurrence-schema.sql in the intended database.
SELECT DB_NAME() AS DatabaseName,
    COL_LENGTH(N'dbo.Estimates',N'RecurrencePlan') AS EstimatePlanBytes,
    COL_LENGTH(N'dbo.Projects',N'RecurrencePlan') AS ProjectPlanBytes,
    @@TRANCOUNT AS OpenTransactions;

SELECT OBJECT_NAME(parent_object_id) AS TableName, name AS ConstraintName,
    is_disabled AS IsDisabled, is_not_trusted AS IsNotTrusted
FROM sys.check_constraints
WHERE name IN (N'CK_Estimates_RecurrenceFrequency',N'CK_Projects_RecurrenceFrequency',
    N'CK_Estimates_RecurrencePlan',N'CK_Projects_RecurrencePlan')
ORDER BY name;

SELECT name AS TriggerName, is_disabled AS IsDisabled
FROM sys.triggers WHERE object_id=OBJECT_ID(N'dbo.TR_Projects_CompletedRecurrenceReadOnly');

SELECT COL_LENGTH(N'dbo.ServiceVisits', N'RecurrenceRetired') AS RetiredColumnBytes;
SELECT name AS ConstraintName, is_disabled AS IsDisabled, is_not_trusted AS IsNotTrusted
FROM sys.check_constraints WHERE name = N'CK_ServiceVisits_RecurrenceRetired';
