export type RecurrenceRule =
  | { kind: "daily"; interval: number }
  | { kind: "weekly"; interval: number; weekdays: number[] }
  | { kind: "monthly"; interval: number; day: number; missing: "skip" | "last" }
  | { kind: "ordinal"; interval: number; ordinal: 1 | 2 | 3 | 4 | 5 | -1; weekday: number; missing: "skip" | "last" };

export type RecurrenceSegment = {
  effectiveDate: string; startDate: string; endDate: string; rule: RecurrenceRule;
};
export type RecurrencePlan = { version: 1; segments: RecurrenceSegment[] };
export const MAX_OCCURRENCES = 10_000;
const DAY = 86_400_000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "0001-01-01") return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const time = (date: string) => Date.parse(`${date}T00:00:00Z`);
const iso = (value: number) => new Date(value).toISOString().slice(0, 10);
export function dayBefore(date: string): string { return iso(time(date) - DAY); }

export function parseRecurrenceRule(value: unknown): RecurrenceRule {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Choose a recurrence rule.");
  const rule = value as Record<string, unknown>;
  const integer = (value: unknown, min: number, max: number): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
  if (!integer(rule.interval, 1, 1200)) throw new Error("Recurrence interval must be a whole number from 1 to 1200.");
  const interval = rule.interval;
  if (rule.kind === "daily") return { kind: "daily", interval };
  if (rule.kind === "weekly") {
    if (!Array.isArray(rule.weekdays) || !rule.weekdays.length || rule.weekdays.some(day => !integer(day, 0, 6))
      || new Set(rule.weekdays).size !== rule.weekdays.length) throw new Error("Choose distinct weekdays for weekly recurrence.");
    return { kind: "weekly", interval, weekdays: [...rule.weekdays].sort((a, b) => a - b) };
  }
  if (rule.missing !== "skip" && rule.missing !== "last") throw new Error("Choose whether missing dates are skipped or use the last valid date.");
  if (rule.kind === "monthly" && integer(rule.day, 1, 31)) return { kind: "monthly", interval, day: rule.day, missing: rule.missing };
  if (rule.kind === "ordinal" && integer(rule.weekday, 0, 6)
    && (rule.ordinal === -1 || rule.ordinal === 1 || rule.ordinal === 2 || rule.ordinal === 3 || rule.ordinal === 4 || rule.ordinal === 5)) {
    return { kind: "ordinal", interval, weekday: rule.weekday, ordinal: rule.ordinal, missing: rule.missing };
  }
  throw new Error("Choose a valid daily, weekly, or monthly recurrence rule.");
}

export function createRecurrencePlan(startDate: string, endDate: string, rule: unknown): RecurrencePlan {
  if (!validDate(startDate) || !validDate(endDate) || endDate < startDate) throw new Error("Choose valid start/end dates; end cannot precede start.");
  return { version: 1, segments: [{ effectiveDate: startDate, startDate, endDate, rule: parseRecurrenceRule(rule) }] };
}

export function legacyRule(startDate: string, frequency: string): RecurrenceRule {
  if (!validDate(startDate)) throw new Error("Recurring work needs a valid start date.");
  const date = new Date(time(startDate));
  if (frequency === "Weekly" || frequency === "Biweekly") return {
    kind: "weekly", interval: frequency === "Weekly" ? 1 : 2, weekdays: [date.getUTCDay()],
  };
  const months: Record<string, number> = { Monthly: 1, Quarterly: 3, SemiAnnually: 6, Annually: 12 };
  if (!months[frequency]) throw new Error("Recurring work has an unsupported frequency.");
  return { kind: "monthly", interval: months[frequency], day: date.getUTCDate(), missing: "last" };
}

export function resolveRecurrencePlan(startDate: string | null, endDate: string | null, frequency: string | null, stored?: string | null): RecurrencePlan {
  if (!stored) {
    if (frequency === "Custom") throw new Error("Custom recurrence rule is missing.");
    return createRecurrencePlan(startDate ?? "", endDate ?? "", legacyRule(startDate ?? "", frequency ?? ""));
  }
  let value: unknown;
  try { value = JSON.parse(stored); } catch { throw new Error("Stored recurrence plan is invalid JSON."); }
  if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1
    || !("segments" in value) || !Array.isArray(value.segments) || !value.segments.length) throw new Error("Stored recurrence plan is invalid.");
  const segments: RecurrenceSegment[] = value.segments.map((raw: unknown) => {
    if (!raw || typeof raw !== "object" || !("startDate" in raw) || !("endDate" in raw) || !("effectiveDate" in raw) || !("rule" in raw)
      || !validDate(raw.startDate) || !validDate(raw.endDate) || !validDate(raw.effectiveDate)
      || raw.endDate < raw.startDate || raw.effectiveDate < raw.startDate
      || raw.effectiveDate > raw.endDate) throw new Error("Stored recurrence segment is invalid.");
    return { startDate: raw.startDate, endDate: raw.endDate, effectiveDate: raw.effectiveDate, rule: parseRecurrenceRule(raw.rule) };
  });
  if (segments.length > 100 || segments.some((segment, i) => i > 0 && segment.effectiveDate <= segments[i - 1].effectiveDate)) {
    throw new Error("Recurrence history must be ordered and contain at most 100 changes.");
  }
  return { version: 1, segments };
}

function segmentDates(segment: RecurrenceSegment, first: string, last: string): string[] {
  const { rule } = segment;
  const anchor = time(segment.startDate);
  const dates: string[] = [];
  function push(date: string) {
    if (date >= first && date <= last) dates.push(date);
    if (dates.length > MAX_OCCURRENCES) throw new Error(`The agreement exceeds ${MAX_OCCURRENCES.toLocaleString("en-US")} service occurrences. Shorten its date range or increase its interval.`);
  }
  if (rule.kind === "daily") {
    const interval = rule.interval * DAY;
    for (let cursor = anchor + Math.ceil((time(first) - anchor) / interval) * interval; cursor <= time(last); cursor += interval) push(iso(cursor));
    return dates;
  }
  if (rule.kind === "weekly") {
    const monday = anchor - ((new Date(anchor).getUTCDay() + 6) % 7) * DAY;
    const interval = rule.interval * 7 * DAY;
    const weekdays = rule.weekdays.map(day => (day + 6) % 7).sort((a, b) => a - b);
    for (let week = monday + Math.floor((time(first) - monday) / interval) * interval; week <= time(last); week += interval) {
      for (const day of weekdays) {
        const cursor = week + day * DAY;
        if (cursor >= time(first) && cursor <= time(last)) push(iso(cursor));
      }
    }
    return dates;
  }
  const anchorDate = new Date(anchor);
  const anchorMonth = anchorDate.getUTCFullYear() * 12 + anchorDate.getUTCMonth();
  const firstDate = new Date(time(first));
  const offset = firstDate.getUTCFullYear() * 12 + firstDate.getUTCMonth() - anchorMonth;
  for (let index = Math.max(0, Math.floor(offset / rule.interval)); ; index++) {
    const monthIndex = anchorMonth + index * rule.interval;
    const year = Math.floor(monthIndex / 12);
    if (year > 9999) break;
    const month = monthIndex % 12 + 1;
    const prefix = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-`;
    if (`${prefix}01` > last) break;
    const base = new Date(`${prefix}01T00:00:00Z`);
    const next = new Date(base); next.setUTCMonth(next.getUTCMonth() + 1); next.setUTCDate(0);
    const days = next.getUTCDate();
    let day: number;
    if (rule.kind === "monthly") {
      if (rule.day > days && rule.missing === "skip") continue;
      day = Math.min(days, rule.day);
    } else {
      const lastMatching = days - ((next.getUTCDay() - rule.weekday + 7) % 7);
      day = rule.ordinal === -1 ? lastMatching : 1 + ((rule.weekday - base.getUTCDay() + 7) % 7) + (rule.ordinal - 1) * 7;
      if (day > days) {
        if (rule.missing === "skip") continue;
        day = lastMatching;
      }
    }
    push(`${prefix}${String(day).padStart(2, "0")}`);
  }
  return dates;
}

export function recurrenceDates(plan: RecurrencePlan, rangeStart?: string, rangeEnd?: string): string[] {
  if ((rangeStart !== undefined && !validDate(rangeStart)) || (rangeEnd !== undefined && !validDate(rangeEnd))
    || (rangeStart && rangeEnd && rangeEnd < rangeStart)) throw new Error("Choose a valid recurrence date range.");
  const dates = plan.segments.flatMap((segment, i) => {
    const first = [segment.startDate, segment.effectiveDate, rangeStart ?? "0001-01-01"].sort().at(-1)!;
    const last = [segment.endDate, rangeEnd ?? "9999-12-31", plan.segments[i + 1] ? dayBefore(plan.segments[i + 1].effectiveDate) : "9999-12-31"].sort()[0];
    return first > last ? [] : segmentDates(segment, first, last);
  });
  if (dates.length > MAX_OCCURRENCES) throw new Error(`The agreement exceeds ${MAX_OCCURRENCES} service occurrences.`);
  return dates;
}

export function describeRecurrence(rule: RecurrenceRule): string {
  if (rule.kind === "daily") return `Every ${rule.interval === 1 ? "day" : `${rule.interval} days`}`;
  if (rule.kind === "weekly") return `Every ${rule.interval === 1 ? "week" : `${rule.interval} weeks`} on ${rule.weekdays.map(day => WEEKDAYS[day]).join(", ")}`;
  const interval = rule.interval === 1 ? "month" : `${rule.interval} months`;
  if (rule.kind === "monthly") return `Every ${interval} on day ${rule.day} (${rule.missing === "skip" ? "skip missing dates" : "use last day if missing"})`;
  const ordinal = { 1: "first", 2: "second", 3: "third", 4: "fourth", 5: "fifth", "-1": "last" }[rule.ordinal];
  return `Every ${interval} on the ${ordinal} ${WEEKDAYS[rule.weekday]}${rule.ordinal === 5 ? ` (${rule.missing === "skip" ? "skip if absent" : "use last matching weekday if absent"})` : ""}`;
}

export function recurrenceForecast(plan: RecurrencePlan, perVisit: number) {
  if (!Number.isFinite(perVisit) || perVisit < 0 || perVisit > Number.MAX_SAFE_INTEGER / 100) throw new Error("Per-visit price exceeds the supported forecast range.");
  const dates = recurrenceDates(plan);
  const cents = Math.round(perVisit * 100);
  if (!Number.isSafeInteger(cents * dates.length)) throw new Error("Projected revenue exceeds the supported range.");
  const months = new Map<string, number>();
  for (const date of dates) months.set(date.slice(0, 7), (months.get(date.slice(0, 7)) ?? 0) + 1);
  return { count: dates.length, total: cents * dates.length / 100,
    months: [...months].map(([month, count]) => ({ month, count, revenue: cents * count / 100 })) };
}
