import { NextRequest, NextResponse } from "next/server";
import { parseProjectCost, ProjectBillAssignmentError, ProjectCostError } from "@/app/lib/project-cost-pricing";
import { removeProjectBillCost, saveProjectBillCost, saveProjectBillCostsBatch } from "@/app/lib/project-costs";
import { COMPLETED_PROJECT_MESSAGE, isCompletedProjectError } from "@/app/lib/project-status";
import { ProjectAccessError, requireProject, requireProjectSession } from "@/app/lib/project-access";
import { getPool, sql } from "@/app/lib/db";

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
}

export async function POST(request: NextRequest) {
  const body: unknown = await request.json().catch(() => null);
  try {
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ProjectCostError("Invalid cost request");
    const requestBody = body as Record<string, unknown>;
    if (!("action" in requestBody)) throw new ProjectCostError("Invalid cost request");
    const session = await requireProjectSession(request, "finances.write");
    if (!("projectId" in requestBody) || !positiveId(requestBody.projectId)) throw new ProjectCostError("Choose a valid project.");
    await requireProject(requestBody.projectId, session.organization.organizationId);
    if (requestBody.action === "remove") {
      if (!("projectId" in requestBody) || !positiveId(requestBody.projectId) || !("costId" in requestBody) || !positiveId(requestBody.costId)) {
        throw new ProjectCostError("Choose a valid project and cost row");
      }
      await removeProjectBillCost(requestBody.projectId, requestBody.costId, session.organization.organizationId);
      return NextResponse.json({ success: true });
    }
    if (requestBody.action === "save-batch") {
      if (typeof requestBody.billId !== "string" || !Array.isArray(requestBody.rows) || requestBody.rows.length === 0 || requestBody.rows.length > 50) {
        throw new ProjectCostError("Choose one supplier bill and enter between 1 and 50 cost rows.");
      }
      const inputs = requestBody.rows.map((row: unknown) => {
        if (typeof row !== "object" || row === null || Array.isArray(row)) throw new ProjectCostError("Enter valid cost rows.");
        return parseProjectCost({ ...row, projectId: requestBody.projectId, billId: requestBody.billId });
      });
      const pool = await getPool();
      const bill = await pool.request().input("id", sql.NChar(10), requestBody.billId)
        .input("org", sql.Int, session.organization.organizationId)
        .query("SELECT 1 AS found FROM dbo.Bills WHERE id = @id AND OrganizationID = @org");
      if (!bill.recordset[0]) throw new ProjectAccessError("Supplier bill not found.", 404);
      const savedCount = await saveProjectBillCostsBatch(inputs, session.organization.organizationId);
      return NextResponse.json({ success: true, savedCount }, { status: 201 });
    }
    if (requestBody.action !== "save") throw new ProjectCostError("Choose a valid cost action");
    const input = parseProjectCost(requestBody);
    const pool = await getPool();
    const bill = await pool.request().input("id", sql.NChar(10), input.billId)
      .input("org", sql.Int, session.organization.organizationId)
      .query("SELECT 1 AS found FROM dbo.Bills WHERE id = @id AND OrganizationID = @org");
    if (!bill.recordset[0]) throw new ProjectAccessError("Supplier bill not found.", 404);
    const costId = "costId" in requestBody ? requestBody.costId : null;
    if (costId !== null && !positiveId(costId)) throw new ProjectCostError("Choose a valid cost row");
    return NextResponse.json({ costId: await saveProjectBillCost(input, costId, session.organization.organizationId) }, { status: costId === null ? 201 : 200 });
  } catch (error) {
    if (error instanceof ProjectAccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof ProjectBillAssignmentError) return NextResponse.json({ error: error.message }, { status: 409 });
    if (isCompletedProjectError(error) || error instanceof ProjectCostError && error.message === COMPLETED_PROJECT_MESSAGE) {
      return NextResponse.json({ error: COMPLETED_PROJECT_MESSAGE }, { status: 409 });
    }
    if (error instanceof ProjectCostError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Project cost request failed", error);
    return NextResponse.json({ error: "Unable to save project costs. Check the database connection and permissions." }, { status: 500 });
  }
}
