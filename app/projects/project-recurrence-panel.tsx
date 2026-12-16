"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { RecurrenceFrequency } from "@/app/lib/estimates";
import {
  createRecurrencePlan,
  legacyRule,
  parseRecurrenceRule,
  recurrenceDates,
  resolveRecurrencePlan,
  type RecurrenceRule,
} from "@/app/lib/recurrence";
import { RecurrenceEditor, RecurrencePlanSummary } from "@/app/components/recurrence-ui";

type ProjectStatus = "Upcoming" | "Active" | "Complete" | string;
type EditorFrequency = RecurrenceFrequency | "Custom";

function utcTomorrow() {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function dayAfter(value: string) {
  if (value >= "9999-12-31") return null;
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export default function ProjectRecurrencePanel({ projectId, projectStatus, canWriteProject, canReadFinances,
  recurrenceFrequency, expectedStartDate, expectedEndDate, recurrencePlan, perVisit }: {
  projectId: number;
  projectStatus: ProjectStatus;
  canWriteProject: boolean;
  canReadFinances: boolean;
  recurrenceFrequency: RecurrenceFrequency;
  expectedStartDate: string | null;
  expectedEndDate: string | null;
  recurrencePlan?: string | null;
  perVisit: number | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [effectiveDate, setEffectiveDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [frequency, setFrequency] = useState<EditorFrequency>(recurrenceFrequency ?? "Weekly");
  const [customRule, setCustomRule] = useState<RecurrenceRule | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Array<{ visitId: number; date: string; reason: string }>>([]);
  const canEdit = canWriteProject && (projectStatus === "Active" || projectStatus === "Upcoming");

  function earliestEffectiveDate(): string | null {
    let minimum = utcTomorrow();
    try {
      const current = resolveRecurrencePlan(expectedStartDate, expectedEndDate, recurrenceFrequency, recurrencePlan ?? null);
      const afterLatestPhase = dayAfter(current.segments.at(-1)!.effectiveDate);
      if (!afterLatestPhase) return null;
      if (afterLatestPhase > minimum) minimum = afterLatestPhase;
    } catch {
      if (expectedStartDate) {
        const afterStart = dayAfter(expectedStartDate);
        if (!afterStart) return null;
        if (afterStart > minimum) minimum = afterStart;
      }
    }
    return minimum;
  }

  function beginEdit() {
    const minimum = earliestEffectiveDate();
    setEffectiveDate(minimum ?? "");
    setEndDate(minimum && expectedEndDate && expectedEndDate >= minimum ? expectedEndDate : "");
    setFrequency(recurrenceFrequency ?? "Weekly");
    let activeRule: RecurrenceRule | null = null;
    if (recurrenceFrequency === "Custom") {
      try {
        activeRule = resolveRecurrencePlan(expectedStartDate, expectedEndDate, recurrenceFrequency, recurrencePlan ?? null)
          .segments.at(-1)?.rule ?? null;
      } catch {
        activeRule = null;
      }
    }
    setCustomRule(activeRule ?? (recurrenceFrequency === "Custom" ? { kind: "daily", interval: 1 } : null));
    setConflicts([]);
    setError(minimum ? null : "No later valid recurrence phase date is available.");
    setEditing(true);
  }

  async function saveChange(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const minimumEffectiveDate = earliestEffectiveDate();
    if (!minimumEffectiveDate || !effectiveDate || !endDate || effectiveDate < minimumEffectiveDate || endDate < effectiveDate) {
      setError("Choose an effective date after today in UTC and after the latest recurrence phase, with an end date on or after it.");
      return;
    }
    let rule: RecurrenceRule;
    try {
      const selectedRule = frequency === "Custom" ? customRule : legacyRule(effectiveDate, frequency ?? "");
      if (!selectedRule) throw new Error("Choose a custom recurrence rule.");
      rule = parseRecurrenceRule(selectedRule);
      if (recurrenceDates(createRecurrencePlan(effectiveDate, endDate, rule)).length === 0) {
        throw new Error("This rule has no occurrences in the selected date range. Adjust the dates or recurrence before saving.");
      }
    } catch (validationError) {
      setError(validationError instanceof Error ? validationError.message : "Choose a valid recurrence rule.");
      return;
    }
    setSaving(true);
    setError(null);
    setConflicts([]);
    try {
      const response = await fetch(`/api/projects/${projectId}/recurrence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          effectiveDate,
          startDate: effectiveDate,
          endDate,
          rule,
          expectedPlan: recurrencePlan ?? null,
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        if (Array.isArray(result?.conflicts)) {
          setConflicts(result.conflicts.filter((item: unknown): item is { visitId: number; date: string; reason: string } =>
            Boolean(item && typeof item === "object" && "visitId" in item && "date" in item && "reason" in item)));
        }
        throw new Error(result?.error ?? (response.status === 409
          ? "The recurrence or scheduled visits changed. Refresh and review the current schedule."
          : "Unable to update recurrence."));
      }
      setEditing(false);
      router.refresh();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to update recurrence.");
    } finally {
      setSaving(false);
    }
  }

  return <section className="projectHubSection">
    <h2>Recurrence &amp; service forecast</h2>
    <RecurrencePlanSummary startDate={expectedStartDate} endDate={expectedEndDate}
      frequency={recurrenceFrequency ?? "Weekly"} storedPlan={recurrencePlan ?? null}
      perVisit={perVisit} canReadFinances={canReadFinances} />
    {canEdit && !editing && <div className="financeImportActions">
      <button type="button" className="financeImportButton" onClick={beginEdit}>Schedule a future recurrence change</button>
    </div>}
    {canWriteProject && !canEdit && projectStatus === "Complete" &&
      <p className="estimateInternalNote">Recurrence changes are unavailable for completed projects.</p>}
    {editing && <form onSubmit={saveChange}>
      <p className="estimateInternalNote">The new rule starts on the effective date. Existing history is retained; scheduled-visit conflicts block the entire change.</p>
      <div className="financeImportFields">
        <label className="financeImportField">Effective date *
          <input type="date" min={earliestEffectiveDate() ?? "9999-12-31"} value={effectiveDate} onChange={(event) => setEffectiveDate(event.target.value)} required />
        </label>
        <label className="financeImportField">End date *
          <input type="date" min={effectiveDate || utcTomorrow()} value={endDate} onChange={(event) => setEndDate(event.target.value)} required />
        </label>
      </div>
      <RecurrenceEditor frequency={frequency} onFrequencyChange={(value) => {
        setFrequency(value);
        if (value === "Custom" && !customRule) setCustomRule({ kind: "daily", interval: 1 });
      }} customRule={customRule} onCustomRuleChange={setCustomRule}
        startDate={effectiveDate || null} endDate={endDate || null} perVisit={canReadFinances ? perVisit ?? undefined : undefined} />
      {error && <p className="financeImportError" role="alert">{error}</p>}
      {conflicts.length > 0 && <div className="financeImportError" role="alert">
        <p>These scheduled visits conflict with the proposed recurrence change:</p>
        <ul>{conflicts.map((conflict) => <li key={`${conflict.visitId}:${conflict.date}`}>
          Visit {conflict.visitId} · {conflict.date}: {conflict.reason}
        </li>)}</ul>
      </div>}
      <div className="financeImportActions">
        <button type="button" className="financeImportCancel" disabled={saving} onClick={() => setEditing(false)}>Cancel</button>
        <button type="submit" className="financeImportSubmit" disabled={saving}>{saving ? "Saving..." : "Save recurrence change"}</button>
      </div>
    </form>}
  </section>;
}
