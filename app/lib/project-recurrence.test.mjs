import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import sql from "mssql";

const state = {};
globalThis.projectRecurrenceTest = state;
class Transaction {
  async begin() {}
  async commit() { state.committed = true; }
  async rollback() { state.rolledBack = true; }
  request() {
    const inputs = {};
    return {
      input(name, _type, value) { inputs[name] = value; return this; },
      async query(query) {
        state.calls.push({ query, inputs: { ...inputs } });
        if (query.includes("SELECT ProjectStatus AS status")) {
          assert.match(query, /UPDLOCK,HOLDLOCK/);
          assert.match(query, /OrganizationID=@org/);
          return { recordset: inputs.org === 11 && inputs.projectId === 7 ? [state.project] : [] };
        }
        if (query.includes("AS protected")) {
          assert.match(query, /v\.RecurrenceRetired=0 AND v\.RecurrenceDate>=@effective/);
          assert.match(query, /NOT EXISTS\(SELECT 1 FROM OPENJSON\(@keep\)/);
          for (const protectedTable of ["ProjectInvoiceAllocations", "ContractChangeDeductions", "FieldOperationsTaskAssignments"]) assert.ok(query.includes(protectedTable));
          assert.ok(query.includes("v.VisitDate<>v.RecurrenceDate"));
          assert.ok(query.includes("v.CompletedAt IS NOT NULL"));
          assert.ok(query.includes("NULLIF(LTRIM(RTRIM(v.Notes)),N'') IS NOT NULL"));
          assert.ok(query.includes("t.SortOrder=li.LineNumber"));
          return { recordset: state.visits };
        }
        return { recordset: [] };
      },
    };
  }
}
state.pool = {};
state.sql = { ...sql, Transaction };
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/app/lib/")) return nextResolve(new URL(`./${specifier.slice(10)}.ts`, import.meta.url).href, context);
    if (specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier) && context.parentURL?.includes("/app/")) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === new URL("./db.ts", import.meta.url).href) return {
      format: "module", shortCircuit: true,
      source: "export const getPool = async () => globalThis.projectRecurrenceTest.pool; export const sql = globalThis.projectRecurrenceTest.sql;",
    };
    if (url === new URL("./project-access.ts", import.meta.url).href) return {
      format: "module", shortCircuit: true,
      source: `export { ProjectAccessError } from "./project-access-error.ts";
      export const requireProjectSession = async (_request, permission) => {
        globalThis.projectRecurrenceTest.permission=permission;
        if (globalThis.projectRecurrenceTest.denied) throw globalThis.projectRecurrenceTest.denied;
        return { organization: { organizationId: 11 } };
      };`,
    };
    return nextLoad(url, context);
  },
});
const { changeProjectRecurrence } = await import("./project-recurrence.ts");
const { ProjectAccessError } = await import("./project-access-error.ts");
const { POST } = await import("../api/projects/[projectId]/recurrence/route.ts");
const { recurrenceDates } = await import("./recurrence.ts");
const { ensureRecurringVisits } = await import("./recurring-schedule.ts");
const future = new Date(Date.UTC(new Date().getUTCFullYear() + 2, 0, 1)).toISOString().slice(0, 10);
const end = `${future.slice(0, 4)}-12-31`;
const input = () => ({ effectiveDate: `${future.slice(0, 4)}-07-01`, startDate: `${future.slice(0, 4)}-07-01`,
  endDate: end, expectedPlan: null, rule: { kind: "ordinal", interval: 1, ordinal: 2, weekday: 2, missing: "skip" } });
function reset() {
  Object.assign(state, { calls: [], visits: [], committed: false, rolledBack: false, denied: null,
    project: { status: "Active", kind: "Service", frequency: "Weekly", startDate: future, endDate: end, plan: null, perVisit: 200 } });
}
test("effective recurrence edit retains historical phases and retires only selected untouched visits", async () => {
  reset();
  state.visits = [{ visitId: 100, date: input().effectiveDate, protected: false }];
  await changeProjectRecurrence(7, 11, input());
  assert.equal(state.committed, true);
  const update = state.calls.find(call => call.query.includes("UPDATE dbo.Projects"));
  const plan = JSON.parse(update.inputs.plan);
  assert.equal(plan.segments.length, 2);
  assert.equal(plan.segments[0].startDate, future);
  assert.equal(plan.segments[1].effectiveDate, input().effectiveDate);
  assert.ok(recurrenceDates(plan).some(date => date < input().effectiveDate));
  assert.equal(update.inputs.org, 11);
  const retirement = state.calls.find(call => call.query.includes("RecurrenceRetired=1"));
  assert.equal(retirement.inputs.removeIds, "[100]");
  assert.match(retirement.query, /Status='Skipped', RecurrenceRetired=1/);
  assert.doesNotMatch(retirement.query, /DELETE/);
});
test("conflicts, stale plans, completed projects and cross-organization access block all writes", async () => {
  for (const patch of [
    { visits: [{ visitId: 9, date: end, reason: "Billed visit", protected: true }] },
    { project: { status: "Complete", kind: "Service", plan: null } },
    { project: { status: "Active", kind: "Service", plan: "{}" } },
  ]) {
    reset(); Object.assign(state, patch);
    await assert.rejects(changeProjectRecurrence(7, 11, input()), error => error.status === 409);
    assert.equal(state.rolledBack, true);
    assert.ok(!state.calls.some(call => call.query.includes("RecurrenceRetired=1") || call.query.includes("UPDATE dbo.Projects")));
  }
  reset();
  await assert.rejects(changeProjectRecurrence(7, 22, input()), error => error.status === 404);
});
test("endpoint requires project write permission and returns structured conflicts without leaking another organization", async () => {
  reset();
  const request = body => new Request("http://localhost/api/projects/7/recurrence", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  state.visits = [{ visitId: 9, date: end, reason: "Billed visit", protected: true }];
  const response = await POST(request(input()), { params: Promise.resolve({ projectId: "7" }) });
  assert.equal(state.permission, "projects.write");
  assert.equal(response.status, 409);
  assert.deepEqual((await response.json()).conflicts, [{ visitId: 9, date: end, reason: "Billed visit" }]);
  reset(); state.denied = new ProjectAccessError("Forbidden", 403);
  assert.equal((await POST(request(input()), { params: Promise.resolve({ projectId: "7" }) })).status, 403);
  assert.equal(state.calls.length, 0);
});
test("invalid dates, zero-occurrence phases and noninteger intervals are rejected before writes", async () => {
  reset();
  for (const patch of [
    { effectiveDate: new Date().toISOString().slice(0, 10) }, { endDate: "bad" }, { expectedPlan: true },
    { rule: { kind: "daily", interval: 1.5 } },
    { endDate: input().effectiveDate, rule: { kind: "ordinal", interval: 1, ordinal: 5, weekday: 1, missing: "skip" } },
  ]) await assert.rejects(changeProjectRecurrence(7, 11, { ...input(), ...patch }));
  assert.equal(state.calls.length, 0);
});
test("visit generation uses custom dates and detects a stale plan after acquiring the project lock", async () => {
  reset();
  const stored = JSON.stringify({ version: 1, segments: [{ startDate: future, endDate: end, effectiveDate: future, rule: input().rule }] });
  await ensureRecurringVisits(new Transaction(), 7, future, end, "Custom", future, end, stored);
  const generation = state.calls[0];
  assert.equal(generation.inputs.plan, stored);
  assert.equal(JSON.parse(generation.inputs.dates).length, 12);
  assert.match(generation.query, /ISNULL\(@currentPlan, ''\) <> ISNULL\(@plan, ''\)/);
  assert.match(generation.query, /known\.RecurrenceDate = d\.RecurrenceDate/);
  assert.match(generation.query, /Status = 'Scheduled', RecurrenceRetired = 0/);
  assert.match(generation.query, /v\.RecurrenceRetired = 1/);
});
