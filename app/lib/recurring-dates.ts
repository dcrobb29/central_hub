import { recurrenceDates, resolveRecurrencePlan } from "./recurrence";

export const RECURRENCE_FREQUENCIES = ["Weekly", "Biweekly", "Monthly", "Quarterly", "SemiAnnually", "Annually", "Custom"] as const;
export type RecurringFrequency = (typeof RECURRENCE_FREQUENCIES)[number];

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "0001-01-01") return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateRecurringSchedule(startDate: unknown, endDate: unknown, frequency: unknown, stored?: string | null): void {
  if (!isCalendarDate(startDate)) throw new Error("Enter a valid expected start date for recurring work");
  if (!isCalendarDate(endDate)) throw new Error("Enter a valid expected end date for recurring work");
  if (endDate < startDate) throw new Error("Expected end date can't be before the expected start date");
  if (!RECURRENCE_FREQUENCIES.some((candidate) => candidate === frequency)) {
    throw new Error("Choose a valid recurrence frequency");
  }
  const dates = recurrenceDates(resolveRecurrencePlan(startDate, endDate, String(frequency), stored));
  if (!dates.length) throw new Error("The recurrence rule produces no visits within the selected dates.");
}

export function getRecurringDates(
  startDate: string,
  endDate: string,
  frequency: RecurringFrequency,
  rangeStart = startDate,
  rangeEnd = endDate,
  stored?: string | null,
): string[] {
  validateRecurringSchedule(startDate, endDate, frequency, stored);
  return recurrenceDates(resolveRecurrencePlan(startDate, endDate, frequency, stored), rangeStart, rangeEnd);
}
