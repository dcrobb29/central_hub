"use client";

import { useMemo } from "react";
import {
  createRecurrencePlan,
  dayBefore,
  describeRecurrence,
  legacyRule,
  recurrenceDates,
  recurrenceForecast,
  resolveRecurrencePlan,
  type RecurrencePlan,
  type RecurrenceRule,
} from "@/app/lib/recurrence";
import type { RecurrenceFrequency } from "@/app/lib/estimates";
import styles from "./recurrence-ui.module.css";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const FREQUENCIES: Exclude<RecurrenceFrequency, null>[] = [
  "Weekly", "Biweekly", "Monthly", "Quarterly", "SemiAnnually", "Annually",
];
const FREQUENCY_LABELS: Record<string, string> = {
  Weekly: "Weekly", Biweekly: "Every other week", Monthly: "Monthly", Quarterly: "Quarterly",
  SemiAnnually: "Semi-annually", Annually: "Annually", Custom: "Custom",
};
const DEFAULT_RULE: RecurrenceRule = { kind: "daily", interval: 1 };
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function previewFor(frequency: RecurrenceFrequency | "Custom", startDate: string | null, endDate: string | null,
  customRule?: RecurrenceRule | null): { plan: RecurrencePlan; rule: RecurrenceRule } {
  if (!startDate || !endDate || startDate > endDate) {
    throw new Error("Choose a valid start date and end date before previewing recurrence.");
  }
  const rule = frequency === "Custom"
    ? customRule
    : legacyRule(startDate, frequency ?? "");
  if (!rule) throw new Error("Choose a custom recurrence rule.");
  return { plan: createRecurrencePlan(startDate, endDate, rule), rule };
}

export function RecurrenceRuleFields({ rule, onChange }: {
  rule: RecurrenceRule;
  onChange: (rule: RecurrenceRule) => void;
}) {
  const patch = (value: Partial<RecurrenceRule>) => onChange({ ...rule, ...value } as RecurrenceRule);
  const missing = rule.kind === "monthly" || (rule.kind === "ordinal" && rule.ordinal === 5);
  return <div className={styles.ruleFields}>
    <label className={styles.field}>Repeat every
      <input type="number" min={1} max={1200} step={1} value={rule.interval}
        onChange={(event) => patch({ interval: Number(event.target.value) })} />
      <span>{rule.kind === "daily" ? "day(s)" : rule.kind === "weekly" ? "week(s)" : "month(s)"}</span>
    </label>
    <label className={styles.field}>Pattern
      <select value={rule.kind === "ordinal" ? "ordinal" : rule.kind}
        onChange={(event) => onChange(event.target.value === "daily" ? { kind: "daily", interval: rule.interval }
          : event.target.value === "weekly" ? { kind: "weekly", interval: rule.interval, weekdays: [1] }
            : event.target.value === "monthly" ? { kind: "monthly", interval: rule.interval, day: 1, missing: "last" }
              : { kind: "ordinal", interval: rule.interval, ordinal: 1, weekday: 1, missing: "last" })}>
        <option value="daily">Every N days</option>
        <option value="weekly">Selected weekdays</option>
        <option value="monthly">Numbered day of the month</option>
        <option value="ordinal">Ordinal weekday of the month</option>
      </select>
    </label>
    {rule.kind === "weekly" && <fieldset className={styles.weekdays}>
      <legend>Days of the week</legend>
      {WEEKDAYS.map((day, index) => <label key={day}>
        <input type="checkbox" checked={rule.weekdays.includes(index)}
          onChange={(event) => {
            const weekdays = event.target.checked
              ? [...rule.weekdays, index].sort((a, b) => a - b)
              : rule.weekdays.filter((value) => value !== index);
            onChange({ ...rule, weekdays });
          }} />
        {day}
      </label>)}
      {!rule.weekdays.length && <span className={styles.validation}>Select at least one weekday.</span>}
    </fieldset>}
    {rule.kind === "monthly" && <>
      <label className={styles.field}>Day of month
        <input type="number" min={1} max={31} step={1} value={rule.day}
          onChange={(event) => patch({ day: Number(event.target.value) })} />
      </label>
      <MissingDateChoice value={rule.missing} onChange={(missingValue) => patch({ missing: missingValue })} />
    </>}
    {rule.kind === "ordinal" && <>
      <label className={styles.field}>Week in month
        <select value={rule.ordinal} onChange={(event) => patch({ ordinal: Number(event.target.value) as 1 | 2 | 3 | 4 | 5 | -1 })}>
          <option value={1}>First</option><option value={2}>Second</option><option value={3}>Third</option>
          <option value={4}>Fourth</option><option value={5}>Fifth</option><option value={-1}>Last</option>
        </select>
      </label>
      <label className={styles.field}>Weekday
        <select value={rule.weekday} onChange={(event) => patch({ weekday: Number(event.target.value) })}>
          {WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}
        </select>
      </label>
      {missing && <MissingDateChoice value={rule.missing} onChange={(missingValue) => patch({ missing: missingValue })} />}
    </>}
  </div>;
}

function MissingDateChoice({ value, onChange }: { value: "skip" | "last"; onChange: (value: "skip" | "last") => void }) {
  return <label className={styles.field}>If the date does not exist
    <select value={value} onChange={(event) => onChange(event.target.value as "skip" | "last")}>
      <option value="last">Use the last valid date</option>
      <option value="skip">Skip that month</option>
    </select>
  </label>;
}

export function RecurrenceEditor({ frequency, onFrequencyChange, customRule, onCustomRuleChange, startDate, endDate, perVisit }: {
  frequency: RecurrenceFrequency | "Custom";
  onFrequencyChange: (frequency: RecurrenceFrequency | "Custom") => void;
  customRule: RecurrenceRule | null;
  onCustomRuleChange: (rule: RecurrenceRule) => void;
  startDate: string | null;
  endDate: string | null;
  perVisit?: number;
}) {
  const preview = useMemo(() => {
    try { return { ...previewFor(frequency, startDate, endDate, customRule), error: null }; }
    catch (error) { return { plan: null, rule: null, error: error instanceof Error ? error.message : "Unable to preview recurrence." }; }
  }, [frequency, startDate, endDate, customRule]);
  return <div className={styles.editor}>
    <label className={styles.field}>Recurrence
      <select value={frequency ?? "Weekly"} onChange={(event) => onFrequencyChange(event.target.value as RecurrenceFrequency | "Custom")}>
        {FREQUENCIES.map((value) => <option key={value} value={value}>{FREQUENCY_LABELS[value]}</option>)}
        <option value="Custom">Custom</option>
      </select>
    </label>
    {frequency === "Custom" && <RecurrenceRuleFields rule={customRule ?? DEFAULT_RULE} onChange={onCustomRuleChange} />}
    {preview.error ? <p className={styles.validation} role="alert">{preview.error}</p> : preview.plan && preview.rule
      ? <RecurrencePreview plan={preview.plan} rule={preview.rule} perVisit={perVisit} />
      : null}
  </div>;
}

export function RecurrencePlanSummary({ startDate, endDate, frequency, storedPlan, perVisit, canReadFinances = true }: {
  startDate: string | null;
  endDate: string | null;
  frequency: RecurrenceFrequency | "Custom";
  storedPlan?: string | null;
  perVisit?: number | null;
  canReadFinances?: boolean;
}) {
  const result = useMemo(() => {
    try {
      const plan = resolveRecurrencePlan(startDate, endDate, frequency, storedPlan);
      return { plan, error: null };
    } catch (error) {
      return { plan: null, error: error instanceof Error ? error.message : "Unable to read recurrence plan." };
    }
  }, [startDate, endDate, frequency, storedPlan]);
  if (result.error || !result.plan) return <p className={styles.validation} role="alert">{result.error}</p>;
  return <RecurrencePlanDetails plan={result.plan} perVisit={canReadFinances ? perVisit : null} />;
}

export function RecurrencePlanDetails({ plan, perVisit }: { plan: RecurrencePlan; perVisit?: number | null }) {
  let occurrences: string[];
  let forecast: ReturnType<typeof recurrenceForecast>;
  try {
    occurrences = recurrenceDates(plan);
    forecast = perVisit == null ? { count: occurrences.length, total: 0, months: [] } : recurrenceForecast(plan, perVisit);
  } catch (error) {
    return <p className={styles.validation} role="alert">{error instanceof Error ? error.message : "Unable to calculate recurrence forecast."}</p>;
  }
  return <>
    <div className={styles.history}>
      {plan.segments.map((segment, index) => {
        const nextPhase = plan.segments[index + 1];
        const effectiveEndDate = nextPhase ? [segment.endDate, dayBefore(nextPhase.effectiveDate)].sort()[0] : segment.endDate;
        return <div key={`${segment.effectiveDate}:${index}`}>
          <strong>{describeRecurrence(segment.rule)}</strong>
          <span>Effective {segment.effectiveDate} · {segment.startDate} through {effectiveEndDate}</span>
        </div>;
      })}
    </div>
    <RecurrencePreviewContent occurrences={occurrences} forecast={forecast} perVisit={perVisit} />
  </>;
}

function RecurrencePreview({ plan, rule, perVisit }: { plan: RecurrencePlan; rule: RecurrenceRule; perVisit?: number }) {
  let occurrences: string[];
  let forecast: ReturnType<typeof recurrenceForecast>;
  try {
    occurrences = recurrenceDates(plan);
    forecast = perVisit == null
      ? { count: occurrences.length, total: 0, months: [] }
      : recurrenceForecast(plan, perVisit);
  } catch (error) {
    return <p className={styles.validation} role="alert">{error instanceof Error ? error.message : "Unable to calculate recurrence forecast."}</p>;
  }
  return <>
    <p className={styles.ruleDescription}>{describeRecurrence(rule)}</p>
    <RecurrencePreviewContent occurrences={occurrences} forecast={forecast} perVisit={perVisit} />
  </>;
}

function RecurrencePreviewContent({ occurrences, forecast, perVisit }: {
  occurrences: string[];
  forecast: ReturnType<typeof recurrenceForecast>;
  perVisit?: number | null;
}) {
  const monthsToShow = forecast.months.slice(0, 24);
  return <section className={styles.preview} aria-label="Recurrence forecast">
    {occurrences.length === 0
      ? <p className={styles.validation} role="alert">This rule has no occurrences in the selected date range. Adjust the dates or recurrence before saving.</p>
      : <>
        <p><strong>{occurrences.length.toLocaleString()} occurrence{occurrences.length === 1 ? "" : "s"}</strong>
          {occurrences.length > 0 && <> · Next dates: {occurrences.slice(0, 5).join(", ")}</>}</p>
        {perVisit != null && <>
          <p>Per visit {currency.format(perVisit)} · Projected total {currency.format(forecast.total)}</p>
          {forecast.months.length > 0 && <div className={styles.monthTable}>
            <strong>Projected visits and revenue by month</strong>
            <div className={styles.monthRows}>{monthsToShow.map((month) => <div key={month.month}>
              <span>{month.month}</span><span>{month.count} visits</span><span>{currency.format(month.revenue)}</span>
            </div>)}</div>
            {forecast.months.length > monthsToShow.length && <small>Showing the first 24 of {forecast.months.length} months.</small>}
          </div>}
        </>}
      </>}
  </section>;
}
