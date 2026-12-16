import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/app/lib/")) {
      return nextResolve(new URL(`../../../lib/${specifier.slice("@/app/lib/".length)}.ts`, import.meta.url).href, context);
    }
    if (specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier) && context.parentURL?.includes("/app/")) {
      return nextResolve(`${specifier}.ts`, context);
    }
    if (specifier === "next/server" || specifier === "next/headers") return nextResolve(`${specifier}.js`, context);
    return nextResolve(specifier, context);
  },
});

const { parseEstimate } = await import("./route.ts");
const input = {
  estimateName: "Recurring validation test",
  engagementType: "Service",
  recurrenceFrequency: "Weekly",
  expectedStartDate: "2026-10-07",
  expectedEndDate: "2026-10-21",
  markupMode: "perLine",
  groupingMode: "None",
  scopes: [],
  lines: [{ description: "General work", unitName: "HR", quantity: 1, unitCost: 10, lineType: "Labor" }],
};

test("recurring estimates require a real end date no earlier than their start", () => {
  for (const expectedEndDate of [undefined, null, "", "2026-02-30", "2026-10-06"]) {
    assert.throws(() => parseEstimate({ ...input, expectedEndDate }), /end date/);
  }
  assert.equal(parseEstimate(input).expectedEndDate, "2026-10-21");
});

test("one-time projects still do not require recurrence dates", () => {
  const parsed = parseEstimate({ ...input, engagementType: "Project", expectedStartDate: null, expectedEndDate: null });
  assert.equal(parsed.expectedStartDate, null);
  assert.equal(parsed.expectedEndDate, null);
  assert.equal(parsed.recurrenceFrequency, null);
});

test("custom recurrence API validates the rule, rejects empty schedules and preserves its complete plan", () => {
  const body = { ...input, recurrenceFrequency: "Custom", expectedStartDate: "2026-11-01", expectedEndDate: "2027-01-31",
    recurrenceRule: { kind: "ordinal", interval: 1, ordinal: 2, weekday: 2, missing: "skip" } };
  const parsed = parseEstimate(body);
  assert.equal(parsed.recurrenceFrequency, "Custom");
  assert.deepEqual(JSON.parse(parsed.recurrencePlan).segments[0].rule, body.recurrenceRule);
  for (const patch of [{ recurrenceRule: null }, { recurrenceRule: { kind: "weekly", interval: 1, weekdays: [] } },
    { expectedEndDate: "2026-11-01" }]) assert.throws(() => parseEstimate({ ...body, ...patch }));
});
