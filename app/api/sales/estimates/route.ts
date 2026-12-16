import { NextRequest, NextResponse } from "next/server";
import { currencyValue, decimalValue, MAX_DECIMAL_4 } from "@/app/lib/decimal-input";
import { validateEstimateTotals } from "@/app/lib/estimate-pricing";
import { integerValue, isoDateString } from "@/app/lib/validation";
import { COMPLETED_PROJECT_MESSAGE, isCompletedProjectError } from "@/app/lib/project-status";
import { InvalidUnitPresetError } from "@/app/lib/unit-presets";
import { parseNotes } from "@/app/lib/document-notes";
import { ProjectAccessError, requireProjectSession } from "@/app/lib/project-access";
import { optionalCustomerId } from "@/app/lib/customer-fields";
import { getPool, sql } from "@/app/lib/db";
import { isEditableEstimateStatus } from "@/app/lib/estimate-status";
import type { InitialAlternateInput } from "@/app/lib/contract-changes";
import { isCalendarDate as validApprovalDate } from "@/app/lib/recurring-dates";
import { RECURRENCE_FREQUENCIES, isCalendarDate, validateRecurringSchedule } from "@/app/lib/recurring-dates";
import { createRecurrencePlan, recurrenceForecast, resolveRecurrencePlan } from "@/app/lib/recurrence";
import { calculateEstimate } from "@/app/lib/estimate-pricing";
import {
  createEstimate,
  getEstimateDetails,
  getEstimates,
  setEstimatePrintOptions,
  setEstimateStatus,
  winEstimate,
  type CreateEstimateInput,
  type EngagementType,
  type LineType,
  type RecurrenceFrequency,
} from "@/app/lib/estimates";


export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export async function requireBaseEstimate(estimateId:number,organizationId:number) {
  const pool=await getPool();
  const owned=await pool.request().input("id",sql.Int,estimateId).input("org",sql.Int,organizationId)
    .query("SELECT EstimateID FROM dbo.Estimates WHERE EstimateID=@id AND OrganizationID=@org AND DocumentKind='Base'");
  if(!owned.recordset[0])throw new ProjectAccessError("Estimate not found.",404);
}

function numberValue(value: unknown, label: string, minimum: number, maximum = MAX_DECIMAL_4) {
  return decimalValue(value, label, 4, minimum, maximum);
}

function decimalPlaces(value: number, places: number) {
  return Math.abs(value - Number(value.toFixed(places))) < 0.0000001;
}

export function parseEstimate(body: Record<string, unknown>): CreateEstimateInput {
  if (body.customerName != null && typeof body.customerName !== "string") throw new Error("Customer name must be text.");
  const estimateName = typeof body.estimateName === "string" ? body.estimateName.trim() : "";
  const customerName = typeof body.customerName === "string" ? body.customerName.trim() : "";
  const customerId = optionalCustomerId(body.customerId);
  const internalNotes = parseNotes(body.internalNotes, "Internal notes");
  const customerNotes = parseNotes(body.customerNotes, "Customer notes");
  if (!estimateName) throw new Error("Enter an estimate name");
  if (estimateName.length > 150) throw new Error("Estimate name must be 150 characters or fewer.");
  if (customerName.length > 201) throw new Error("Customer name must be 201 characters or fewer.");
  if (body.markupMode !== "perLine" && body.markupMode !== "estimate") {
    throw new Error("Choose line-level or estimate-level markup");
  }
  if (body.groupingMode !== "None" && body.groupingMode !== "Scope" && body.groupingMode !== "Type") {
    throw new Error("Choose a valid grouping mode");
  }

  if (body.engagementType !== "Project" && body.engagementType !== "Service") {
    throw new Error("Choose whether this is a one-time project or recurring work");
  }
  const engagementType: EngagementType = body.engagementType;
  let recurrenceFrequency: RecurrenceFrequency = null;
  let expectedStartDate: string | null = null;
  let expectedEndDate: string | null = null;
  let recurrencePlan: string | null = null;
  if (engagementType === "Service") {
    if (body.recurrenceFrequency === "Custom") {
      if (!isCalendarDate(body.expectedStartDate) || !isCalendarDate(body.expectedEndDate)) throw new Error("Choose valid start and end dates.");
      recurrencePlan = JSON.stringify(createRecurrencePlan(body.expectedStartDate, body.expectedEndDate, body.recurrenceRule));
    }
    validateRecurringSchedule(body.expectedStartDate, body.expectedEndDate, body.recurrenceFrequency, recurrencePlan);
    const frequency = RECURRENCE_FREQUENCIES.find((candidate) => candidate === body.recurrenceFrequency);
    if (!frequency || !isCalendarDate(body.expectedStartDate) || !isCalendarDate(body.expectedEndDate)) {
      throw new Error("Choose a valid recurrence frequency");
    }
    recurrenceFrequency = frequency;
    expectedStartDate = body.expectedStartDate;
    expectedEndDate = body.expectedEndDate;
  }
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 100) {
    throw new Error("Add between 1 and 100 estimate lines");
  }

  if (!Array.isArray(body.scopes) || body.scopes.some((scope) => typeof scope !== "string")) {
    throw new Error("Scopes of work must be a list of names");
  }
  const scopes = (body.scopes as string[]).map((scope) => scope.trim()).filter((scope) => scope.length > 0);
  if (scopes.length > 50 || scopes.some((scope) => scope.length > 150)) {
    throw new Error("Scope names must be 150 characters or fewer, up to 50 scopes");
  }
  if (new Set(scopes).size !== scopes.length) {
    throw new Error("Scope names must be unique");
  }
  if (body.groupingMode === "Scope" && scopes.length === 0) {
    throw new Error("Add at least one scope of work when grouping by scope");
  }

  const estimateMarkupPercent = numberValue(body.estimateMarkupPercent ?? 0, "Estimate markup", 0, 1000);
  const taxPercent = decimalValue(body.taxPercent ?? 0, "Tax percent", 4, 0, 100);
  const roundingIncrement = numberValue(body.roundingIncrement ?? 0, "Rounding option", 0, 100);
  if (![0, 1, 10, 100].includes(roundingIncrement)) throw new Error("Choose no rounding, nearest dollar, $10, or $100");
  if (!decimalPlaces(estimateMarkupPercent, 2)) {
    throw new Error("Estimate markup supports up to two decimal places");
  }

  const lines = body.lines.map((rawLine, index) => {
    if (!isRecord(rawLine)) throw new Error(`Line ${index + 1} is invalid`);
    const description = typeof rawLine.description === "string" ? rawLine.description.trim() : "";
    const unitName = typeof rawLine.unitName === "string" ? rawLine.unitName.trim() : "";
    if (rawLine.unitName != null && typeof rawLine.unitName !== "string") throw new Error(`Line ${index + 1} unit must be text.`);
    if (rawLine.scopeName != null && typeof rawLine.scopeName !== "string") throw new Error(`Line ${index + 1} scope must be text.`);
    if (!description) throw new Error(`Enter a description for line ${index + 1}`);
    if (description.length > 300 || unitName.length > 30) throw new Error(`Line ${index + 1} exceeds a field length limit`);
    const quantity = numberValue(rawLine.quantity, `Line ${index + 1} quantity`, 0.0001);
    const unitCost = currencyValue(rawLine.unitCost, `Line ${index + 1} unit cost`);
    const freightAmount = currencyValue(rawLine.freightAmount ?? 0, `Line ${index + 1} freight`, 0, 1_000_000_000);
    const lineMarkupPercent = numberValue(rawLine.lineMarkupPercent ?? 0, `Line ${index + 1} markup`, 0, 1000);
    if (![quantity, unitCost, freightAmount, lineMarkupPercent].every((value) => decimalPlaces(value, 4))) {
      throw new Error(`Line ${index + 1} supports up to four decimal places for quantity, cost, freight, and markup`);
    }
    const materialId = rawLine.materialId == null ? null : integerValue(rawLine.materialId, `Line ${index + 1} material`);
    const catalogUnitCostAtEntry = rawLine.catalogUnitCostAtEntry == null
      ? null
      : numberValue(rawLine.catalogUnitCostAtEntry, `Line ${index + 1} catalog cost`, 0);
    let catalogPriceDate: string | null = null;
    if (rawLine.catalogPriceDate != null && rawLine.catalogPriceDate !== "") {
      try { catalogPriceDate = isoDateString(rawLine.catalogPriceDate); }
      catch { throw new Error(`Line ${index + 1}: enter a valid catalog price date.`); }
    }
    const rawLineType = rawLine.lineType;
    const lineType: LineType =
      rawLineType === "Material" || rawLineType === "Labor" || rawLineType === "Equipment"
        ? rawLineType
        : (() => { throw new Error(`Choose a valid line type (Material, Labor, or Equipment) for line ${index + 1}`); })();
    const scopeName = typeof rawLine.scopeName === "string" && rawLine.scopeName.trim() ? rawLine.scopeName.trim() : null;
    if (scopeName !== null && !scopes.includes(scopeName)) {
      throw new Error(`Line ${index + 1} is assigned to a scope that was not defined`);
    }
    return {
      description, unitName: unitName || null, quantity, unitCost, freightAmount, lineMarkupPercent,
      materialId, catalogUnitCostAtEntry, catalogPriceDate, lineType, scopeName,
    };
  });

  const result: CreateEstimateInput = {
    estimateName,
    customerName: customerName || null,
    customerId,
    internalNotes,
    customerNotes,
    engagementType,
    recurrenceFrequency,
    recurrencePlan,
    expectedStartDate,
    expectedEndDate,
    markupMode: body.markupMode,
    estimateMarkupPercent,
    taxPercent,
    roundingIncrement,
    groupingMode: body.groupingMode,
    scopes,
    lines,
  };
  validateEstimateTotals(result);
  if (engagementType === "Service") recurrenceForecast(
    resolveRecurrencePlan(expectedStartDate, expectedEndDate, recurrenceFrequency, recurrencePlan),
    calculateEstimate(result).quotedTotal,
  );
  return result;
}

export function parseChangeEstimate(body: Record<string, unknown>): CreateEstimateInput {
  // Deduction prices are resolved from the contract, never accepted as manual entry.
  const lines = Array.isArray(body.lines) ? body.lines.map(line =>
    isRecord(line) && line.operation === "Deduct" ? { ...line, unitCost: 0, freightAmount: 0 } : line) : body.lines;
  return parseEstimate({ ...body, lines, engagementType: "Project", roundingIncrement: 0 });
}

export async function GET(request: NextRequest) {
  const estimateIdText = request.nextUrl.searchParams.get("estimateId");
  if (estimateIdText) {
    const estimateId = Number(estimateIdText);
    if (!Number.isInteger(estimateId) || estimateId < 1) {
      return NextResponse.json({ error: "Invalid estimate ID" }, { status: 400 });
    }
    try {
      const session=await requireProjectSession(request,"sales.read");
      await requireBaseEstimate(estimateId,session.organization.organizationId);
      const details = await getEstimateDetails(estimateId);
      if (!details) return NextResponse.json({ error: "Estimate not found" }, { status: 404 });
      return NextResponse.json(details);
    } catch(error) {
      if(error instanceof ProjectAccessError)return NextResponse.json({error:error.message},{status:error.status});
      console.error("Unable to load estimate details",error);
      return NextResponse.json({ error: "Unable to load estimate details" }, { status: 500 });
    }
  }
  try {
    const session=await requireProjectSession(request,"sales.read");
    return NextResponse.json({ estimates: await getEstimates(session.organization.organizationId) });
  } catch(error) {
    if(error instanceof ProjectAccessError)return NextResponse.json({error:error.message},{status:error.status});
    console.error("Unable to load estimates",error);
    return NextResponse.json({ error: "Unable to load estimates" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body)) return NextResponse.json({ error: "Invalid estimate data" }, { status: 400 });
  let estimateInput: CreateEstimateInput;
  const alternates: InitialAlternateInput[] = [];
  try {
    estimateInput = parseEstimate(body);
    if (body.alternates !== undefined) {
      if (!Array.isArray(body.alternates)) throw new Error("Alternates must be a list.");
      if (body.alternates.length && estimateInput.engagementType !== "Project")
        throw new Error("Alternates are not enabled for recurring agreements.");
      for (const [index, raw] of body.alternates.entries()) {
        if (!isRecord(raw)) throw new Error(`Alternate ${index + 1} is invalid.`);
        try {
          const parsed = parseChangeEstimate(raw);
          const rawLines = raw.lines;
          if (!Array.isArray(rawLines)) throw new Error("Enter alternate lines.");
          alternates.push({ ...parsed, lines: parsed.lines.map((line, lineIndex) => {
            const source = rawLines[lineIndex];
            if (!isRecord(source) || (source.operation !== "Add" && source.operation !== "Deduct"))
              throw new Error("Choose Add or Deduct for every alternate line.");
            if (!line.scopeName) throw new Error("Assign every alternate line to a scope.");
            const target = source.deductLineIndex;
            let deductLineIndex: number | null = null;
            if (source.operation === "Deduct") {
              if (typeof target !== "number" || !Number.isInteger(target) || target < 0 || target >= estimateInput.lines.length)
                throw new Error("Choose an existing base-bid line for each deduction.");
              deductLineIndex = target;
            }
            return { ...line, operation: source.operation, deductLineIndex };
          }) });
        } catch (error) {
          throw new Error(`Alternate ${index + 1}: ${error instanceof Error ? error.message : "Invalid pricing."}`);
        }
      }
    }
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid estimate data" }, { status: 400 });
  }
  try {
    const session=await requireProjectSession(request,"sales.write");
    const estimateId = await createEstimate(estimateInput,session.organization.organizationId,alternates);
    return NextResponse.json({ estimateId }, { status: 201 });
  } catch (error) {
    if(error instanceof ProjectAccessError)return NextResponse.json({error:error.message},{status:error.status});
    if (error instanceof InvalidUnitPresetError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Unable to create estimate", error);
    return NextResponse.json({ error: "Unable to save estimate. Check the database connection and permissions." }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const estimateId = Number(body?.estimateId);
  if (!Number.isInteger(estimateId) || estimateId < 1) {
    return NextResponse.json({ error: "Invalid estimate ID" }, { status: 400 });
  }

  if (body?.action === "set-status") {
    if (!isEditableEstimateStatus(body.status)) {
      return NextResponse.json({ error: "Choose Draft or Lost. Use the approval dialog to mark an estimate won." }, { status: 400 });
    }
    try {
      const session = await requireProjectSession(request, "sales.write");
      await setEstimateStatus(estimateId, session.organization.organizationId, body.status);
      return NextResponse.json({ estimateId, status: body.status });
    } catch (error) {
      if (error instanceof ProjectAccessError) return NextResponse.json({ error: error.message }, { status: error.status });
      console.error("Unable to update estimate status", error);
      return NextResponse.json({ error: "Unable to update estimate status" }, { status: 500 });
    }
  }

  if (body?.action === "set-print-options") {
    if (
      typeof body.showQuantities !== "boolean" ||
      typeof body.showLineTotals !== "boolean" ||
      typeof body.showSummaryTotal !== "boolean" ||
      typeof body.showScopesOfWork !== "boolean" ||
      typeof body.showAlternates !== "boolean"
    ) {
      return NextResponse.json({ error: "Choose which PDF sections to include" }, { status: 400 });
    }
    const printOptions = {
      showQuantities: body.showQuantities,
      showLineTotals: body.showLineTotals,
      showSummaryTotal: body.showSummaryTotal,
      showScopesOfWork: body.showScopesOfWork,
      showAlternates: body.showAlternates,
    };
    try {
      const session=await requireProjectSession(request,"sales.write");
      await requireBaseEstimate(estimateId,session.organization.organizationId);
      await setEstimatePrintOptions(estimateId, printOptions);
      return NextResponse.json({ estimateId, ...printOptions });
    } catch (error) {
      if(error instanceof ProjectAccessError)return NextResponse.json({error:error.message},{status:error.status});
      if (isCompletedProjectError(error)) return NextResponse.json({ error: COMPLETED_PROJECT_MESSAGE }, { status: 409 });
      console.error("Unable to update print preferences", error);
      return NextResponse.json({ error: "Unable to update print preferences" }, { status: 500 });
    }
  }

  if (body?.action === "mark-won") {
    try {
      const session=await requireProjectSession(request,"sales.write");
      const pool=await getPool();
      const owned=await pool.request().input("id",sql.Int,estimateId).input("org",sql.Int,session.organization.organizationId)
        .query("SELECT EstimateID FROM dbo.Estimates WHERE EstimateID=@id AND OrganizationID=@org AND DocumentKind='Base'");
      if(!owned.recordset[0]) throw new ProjectAccessError("Estimate not found.",404);
      const selections=body.alternates??[];
      if(!Array.isArray(selections)||selections.length>100||selections.some((s:unknown)=>!isRecord(s)||
        !Number.isSafeInteger(s.changeId)||Number(s.changeId)<1||!Number.isSafeInteger(s.version)||Number(s.version)<1))
        throw new ProjectAccessError("Choose valid proposed alternates.",400);
      if(new Set(selections.map((s:{changeId:number})=>s.changeId)).size!==selections.length)
        throw new ProjectAccessError("Choose each alternate only once.",400);
      if(selections.length && (!session.permissions.includes("finances.write")||!session.permissions.includes("projects.write")))
        throw new ProjectAccessError("Accepting alternates requires project and finance write permissions.",403);
      if(selections.length && (!validApprovalDate(body.approvedAt)||typeof body.reference!=="string"||!body.reference.trim()||body.reference.length>500))
        throw new ProjectAccessError("Record the customer's approval date and reference for the accepted alternates.",400);
      const projectId = await winEstimate(estimateId,{selections,userId:session.user.userId,
        approvedAt:body.approvedAt??"",reference:body.reference?.trim()??""});
      return NextResponse.json({ estimateId, projectId }, { status: 201 });
    } catch (error) {
      if(error instanceof ProjectAccessError) return NextResponse.json({error:error.message},{status:error.status});
      if (isCompletedProjectError(error)) return NextResponse.json({ error: COMPLETED_PROJECT_MESSAGE }, { status: 409 });
      const reason = error instanceof Error ? error.message : "";
      if (reason === "not-found") return NextResponse.json({ error: "Estimate not found" }, { status: 404 });
      if (reason === "not-draft") return NextResponse.json({ error: "Only Draft estimates can be marked as won. Reopen a Lost estimate as Draft first." }, { status: 409 });
      if (reason === "no-revision") return NextResponse.json({ error: "Estimate has no saved revision" }, { status: 400 });
      if (reason === "invalid-recurring-schedule") return NextResponse.json({ error: "Edit this recurring estimate to supply a valid start date, expected end date, and frequency before accepting it" }, { status: 400 });
      if (typeof error === "object" && error !== null && "number" in error && [2601, 2627].includes(Number(error.number))) {
        return NextResponse.json({ error: "This accepted estimate already has a project" }, { status: 409 });
      }
      return NextResponse.json({ error: "Unable to convert estimate to project" }, { status: 500 });
    }
  }

  return NextResponse.json({ error: "Invalid estimate action" }, { status: 400 });
}
