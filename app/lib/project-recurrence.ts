import { getPool, sql } from "./db";
import { rollbackIfActive } from "./sql-transactions";
import { createRecurrencePlan, recurrenceDates, recurrenceForecast, resolveRecurrencePlan, validDate } from "./recurrence";

export type RecurrenceConflict = { visitId: number; date: string; reason: string };
export class RecurrenceEditError extends Error {
  status: number;
  conflicts: RecurrenceConflict[];
  constructor(message: string, status = 400, conflicts: RecurrenceConflict[] = []) {
    super(message); this.status = status; this.conflicts = conflicts;
  }
}

export async function changeProjectRecurrence(projectId: number, organizationId: number, input: unknown): Promise<void> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new RecurrenceEditError("Enter a recurrence change.");
  const body = input as Record<string, unknown>;
  const today = new Date().toISOString().slice(0, 10);
  if (!validDate(body.effectiveDate) || body.effectiveDate <= today || body.startDate !== body.effectiveDate) {
    throw new RecurrenceEditError("Choose a future effective date (after today in UTC); the new phase starts on that date.");
  }
  if (typeof body.expectedPlan !== "string" && body.expectedPlan !== null) throw new RecurrenceEditError("Reload the project before editing recurrence.");
  if (!validDate(body.endDate) || body.endDate < body.effectiveDate) throw new RecurrenceEditError("Choose an end date on or after the effective date.");
  let phase;
  try {
    phase = createRecurrencePlan(body.effectiveDate, body.endDate, body.rule).segments[0];
    if (!recurrenceDates({ version: 1, segments: [phase] }).length) throw new Error("The new recurrence produces no visits.");
  }
  catch (error) { throw new RecurrenceEditError(error instanceof Error ? error.message : "Choose a valid recurrence rule."); }
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const result = await transaction.request().input("projectId", sql.Int, projectId).input("org", sql.Int, organizationId)
      .query<{ status: string; kind: string; frequency: string | null; startDate: string | null; endDate: string | null; plan: string | null; perVisit: number | null }>(`
        SELECT ProjectStatus AS status, EngagementType AS kind, RecurrenceFrequency AS frequency,
          CONVERT(char(10),ExpectedStartDate,23) AS startDate, CONVERT(char(10),ExpectedEndDate,23) AS endDate,
          RecurrencePlan AS [plan], (SELECT QuotedTotal FROM dbo.EstimateRevisions WHERE EstimateRevisionID=p.AcceptedEstimateRevisionID) AS perVisit
        FROM dbo.Projects p WITH (UPDLOCK,HOLDLOCK) WHERE ProjectID=@projectId AND OrganizationID=@org;
      `);
    const project = result.recordset[0];
    if (!project) throw new RecurrenceEditError("Project not found.", 404);
    if (project.kind !== "Service" || !["Upcoming", "Active"].includes(project.status)) throw new RecurrenceEditError("Only upcoming or active recurring projects can change recurrence.", 409);
    if (project.perVisit === null) throw new RecurrenceEditError("An accepted estimate is required before changing project recurrence.", 409);
    if (project.plan !== body.expectedPlan) throw new RecurrenceEditError("Recurrence changed since this page loaded. Reload before editing.", 409);
    const plan = resolveRecurrencePlan(project.startDate, project.endDate, project.frequency, project.plan);
    if (phase.effectiveDate <= plan.segments.at(-1)!.effectiveDate || plan.segments.length >= 100) {
      throw new RecurrenceEditError("New changes must follow the latest effective date. At most 100 schedule phases are supported.", 409);
    }
    const updated = { ...plan, segments: [...plan.segments, phase] };
    let keep: string[];
    try {
      keep = recurrenceDates(updated, phase.effectiveDate);
      // Validate the full historical plan as well, not only the new phase.
      recurrenceDates(updated);
      recurrenceForecast(updated, project.perVisit);
    } catch (error) { throw new RecurrenceEditError(error instanceof Error ? error.message : "Invalid recurrence range."); }
    const request = () => transaction.request().input("projectId", sql.Int, projectId).input("org", sql.Int, organizationId)
      .input("effective", sql.Date, phase.effectiveDate).input("keep", sql.NVarChar(sql.MAX), JSON.stringify(keep));
    const visits = await request().query<RecurrenceConflict & { protected: boolean }>(`
      SELECT v.ServiceVisitID AS visitId, CONVERT(char(10),v.RecurrenceDate,23) AS date,
        CONVERT(bit,CASE WHEN v.Status<>'Scheduled' OR v.VisitDate<>v.RecurrenceDate
          OR v.CompletedAt IS NOT NULL OR NULLIF(LTRIM(RTRIM(v.Notes)),N'') IS NOT NULL THEN 1
        WHEN EXISTS (
          SELECT 1 FROM dbo.FieldOperationsTasks t WITH (UPDLOCK,HOLDLOCK)
          WHERE t.ServiceVisitID=v.ServiceVisitID AND (
            EXISTS(SELECT 1 FROM dbo.FieldOperationsTaskAssignments a WITH (UPDLOCK,HOLDLOCK) WHERE a.FieldOperationsTaskID=t.FieldOperationsTaskID)
            OR (t.EstimateLineItemID IS NULL AND (t.TaskName<>N'General work' OR t.PlannedLaborHours<>0 OR t.SortOrder<>0))
            OR (t.EstimateLineItemID IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM dbo.EffectiveProjectEstimateLines li WHERE li.ProjectID=@projectId AND li.EstimateLineItemID=t.EstimateLineItemID
                AND t.IsActive=1 AND t.TaskName=LEFT(COALESCE(NULLIF(LTRIM(RTRIM(li.Description)),N''),N'Labor line '+CONVERT(nvarchar(10),li.LineNumber)),150)
                AND t.PlannedLaborHours=CONVERT(decimal(10,2),li.Quantity) AND t.SortOrder=li.LineNumber))
          )) THEN 1
        WHEN EXISTS (
          SELECT 1 FROM dbo.ProjectBillingUnits u WITH (UPDLOCK,HOLDLOCK)
          WHERE u.ServiceVisitID=v.ServiceVisitID AND (
            u.CompletionStatus<>'Upcoming' OR EXISTS (
              SELECT 1 FROM dbo.ProjectBillingScopes s WITH (UPDLOCK,HOLDLOCK) WHERE s.BillingUnitID=u.BillingUnitID AND (
                s.CompletionStatus<>'Upcoming'
                OR EXISTS(SELECT 1 FROM dbo.ProjectInvoiceAllocations a WITH (UPDLOCK,HOLDLOCK) WHERE a.BillingScopeID=s.BillingScopeID)
                OR EXISTS(SELECT 1 FROM dbo.ContractChangeDeductions d WITH (UPDLOCK,HOLDLOCK) WHERE d.BillingScopeID=s.BillingScopeID)
              )))) THEN 1 ELSE 0 END) AS protected,
        N'Visit has assignments, notes, manual changes, completion, billing, or contract history.' AS reason
      FROM dbo.ServiceVisits v WITH (UPDLOCK,HOLDLOCK)
      WHERE v.ProjectID=@projectId AND v.OrganizationID=@org AND v.RecurrenceRetired=0 AND v.RecurrenceDate>=@effective
        AND NOT EXISTS(SELECT 1 FROM OPENJSON(@keep) k WHERE CONVERT(date,k.[value])=v.RecurrenceDate);
    `);
    const conflicts = visits.recordset.filter(visit => visit.protected).map(({ visitId, date, reason }) => ({ visitId, date, reason }));
    if (conflicts.length) throw new RecurrenceEditError("The change would remove protected visits. No changes were saved. Resolve these conflicts or choose a later effective date.", 409, conflicts);
    await request().input("removeIds", sql.NVarChar(sql.MAX), JSON.stringify(visits.recordset.map(visit => visit.visitId)))
      .query(`
        DECLARE @remove TABLE(id int PRIMARY KEY);
        INSERT @remove SELECT CONVERT(int,[value]) FROM OPENJSON(@removeIds);
        UPDATE v SET Status='Skipped', RecurrenceRetired=1
        FROM dbo.ServiceVisits v JOIN @remove r ON r.id=v.ServiceVisitID
        WHERE v.ProjectID=@projectId AND v.OrganizationID=@org;
      `);
    await transaction.request().input("projectId", sql.Int, projectId).input("org", sql.Int, organizationId)
      .input("plan", sql.NVarChar(sql.MAX), JSON.stringify(updated)).input("end", sql.Date, phase.endDate)
      .query(`UPDATE dbo.Projects SET RecurrencePlan=@plan,RecurrenceFrequency='Custom',ExpectedEndDate=@end
        WHERE ProjectID=@projectId AND OrganizationID=@org;`);
    // New occurrences are materialized by the existing planner/billing loaders.
    await transaction.commit();
  } catch (error) {
    await rollbackIfActive(transaction);
    throw error;
  }
}
