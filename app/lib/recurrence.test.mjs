import assert from "node:assert/strict";
import { test } from "node:test";
import { createRecurrencePlan, recurrenceDates, resolveRecurrencePlan, parseRecurrenceRule, recurrenceForecast, describeRecurrence } from "./recurrence.ts";

const dates = (start, end, rule) => recurrenceDates(createRecurrencePlan(start, end, rule));
test("second Tuesday and third Wednesday are ordinal weekdays, not two/three-week intervals", () => {
  const secondTuesday = { kind: "ordinal", interval: 1, ordinal: 2, weekday: 2, missing: "skip" };
  assert.deepEqual(dates("2026-11-01", "2027-02-28", secondTuesday), ["2026-11-10", "2026-12-08", "2027-01-12", "2027-02-09"]);
  assert.deepEqual(dates("2026-11-11", "2026-12-31", secondTuesday), ["2026-12-08"]);
  assert.deepEqual(dates("2026-11-01", "2027-01-31", { ...secondTuesday, ordinal: 3, weekday: 3 }), ["2026-11-18", "2026-12-16", "2027-01-20"]);
  assert.match(describeRecurrence(secondTuesday), /second Tuesday/);
});
test("fifth weekday choices are explicit; last weekday is independently selectable", () => {
  const fifth = { kind: "ordinal", interval: 1, ordinal: 5, weekday: 2, missing: "skip" };
  assert.deepEqual(dates("2026-11-01", "2026-12-31", fifth), ["2026-12-29"]);
  assert.deepEqual(dates("2026-11-01", "2026-12-31", { ...fifth, missing: "last" }), ["2026-11-24", "2026-12-29"]);
  assert.deepEqual(dates("2026-11-01", "2026-12-31", { ...fifth, ordinal: -1 }), ["2026-11-24", "2026-12-29"]);
});
test("daily and alternating multi-weekday schedules honor Monday week boundaries and inclusive ranges", () => {
  assert.deepEqual(dates("2026-11-01", "2026-11-08", { kind: "daily", interval: 3 }), ["2026-11-01", "2026-11-04", "2026-11-07"]);
  const plan = createRecurrencePlan("2026-11-03", "2026-11-22", { kind: "weekly", interval: 2, weekdays: [1, 4] });
  assert.deepEqual(recurrenceDates(plan), ["2026-11-05", "2026-11-16", "2026-11-19"]);
  assert.deepEqual(recurrenceDates(plan, "2026-11-10", "2026-11-19"), ["2026-11-16", "2026-11-19"]);
});
test("month-day rules skip or clamp without drifting, including twelve-month leap dates", () => {
  const monthly = { kind: "monthly", interval: 1, day: 31, missing: "last" };
  assert.deepEqual(dates("2028-01-31", "2028-03-31", monthly), ["2028-01-31", "2028-02-29", "2028-03-31"]);
  assert.deepEqual(dates("2028-01-31", "2028-03-31", { ...monthly, missing: "skip" }), ["2028-01-31", "2028-03-31"]);
  assert.deepEqual(dates("2028-02-29", "2032-02-29", { ...monthly, day: 29, interval: 12, missing: "skip" }), ["2028-02-29", "2032-02-29"]);
  assert.deepEqual(dates("9999-12-01", "9999-12-31", monthly), ["9999-12-31"]);
  assert.deepEqual(dates("0001-01-01", "0001-01-03", { kind: "daily", interval: 1 }), ["0001-01-01", "0001-01-02", "0001-01-03"]);
});
test("effective-dated phases preserve prior months and forecast cents match occurrence count", () => {
  const plan = createRecurrencePlan("2026-11-01", "2027-01-31", { kind: "ordinal", interval: 1, ordinal: 2, weekday: 2, missing: "skip" });
  plan.segments.push(createRecurrencePlan("2026-12-01", "2027-01-31", { kind: "monthly", interval: 1, day: 20, missing: "last" }).segments[0]);
  assert.deepEqual(recurrenceDates(plan), ["2026-11-10", "2026-12-20", "2027-01-20"]);
  const forecast = recurrenceForecast(plan, 200.01);
  assert.equal(forecast.count, 3);
  assert.equal(forecast.total, 600.03);
  assert.deepEqual(forecast.months.map(month => month.revenue), [200.01, 200.01, 200.01]);
  assert.deepEqual(resolveRecurrencePlan(null, null, "Custom", JSON.stringify(plan)), plan);
});
test("invalid types, malformed history, unsafe forecasts and excessive date generation fail explicitly", () => {
  for (const rule of [null, [], { kind: "daily", interval: true }, { kind: "daily", interval: 0 },
    { kind: "daily", interval: 1201 },
    { kind: "daily", interval: 1.5 }, { kind: "weekly", interval: 1, weekdays: [] },
    { kind: "weekly", interval: 1, weekdays: [2, 2] }, { kind: "weekly", interval: 1, weekdays: ["2"] },
    { kind: "monthly", interval: 1, day: 32, missing: "last" }, { kind: "ordinal", interval: 1, ordinal: 6, weekday: 1, missing: "skip" }]) {
    assert.throws(() => parseRecurrenceRule(rule));
  }
  assert.throws(() => createRecurrencePlan("2026-02-30", "2026-12-01", { kind: "daily", interval: 1 }));
  assert.throws(() => resolveRecurrencePlan("2026-01-01", "2026-12-31", "Custom", null), /missing/);
  assert.throws(() => resolveRecurrencePlan(null, null, null, "{}"), /invalid/);
  const plan = createRecurrencePlan("2026-01-01", "2026-01-01", { kind: "daily", interval: 1 });
  assert.throws(() => resolveRecurrencePlan(null, null, null, JSON.stringify({
    ...plan, segments: [{ ...plan.segments[0], effectiveDate: "2026-01-02" }],
  })), /invalid/);
  assert.deepEqual(parseRecurrenceRule({ kind: "daily", interval: 1200 }), { kind: "daily", interval: 1200 });
  const limitStart = "2026-01-01";
  const limitEnd = new Date(Date.parse(`${limitStart}T00:00:00Z`) + 9999 * 86400000).toISOString().slice(0, 10);
  const excessEnd = new Date(Date.parse(`${limitStart}T00:00:00Z`) + 10000 * 86400000).toISOString().slice(0, 10);
  assert.equal(dates(limitStart, limitEnd, { kind: "daily", interval: 1 }).length, 10000);
  assert.throws(() => dates(limitStart, excessEnd, { kind: "daily", interval: 1 }), /10,000/);
  assert.throws(() => dates("2026-01-01", "2060-01-01", { kind: "daily", interval: 1 }), /10,000/);
  assert.throws(() => recurrenceForecast(createRecurrencePlan("2026-01-01", "2026-12-31", { kind: "daily", interval: 1 }), 90_000_000_000_000), /range/);
});
