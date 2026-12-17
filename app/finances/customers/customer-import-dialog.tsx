"use client";

import { useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { CUSTOMER_FIELD_GROUPS, customerLabel, customerToDraft, parseCustomerDetails, type Customer, type CustomerDetails, type CustomerDraft } from "@/app/lib/customer-fields";
import {
  inferCustomerImportMapping, mapCustomerImportRow,
  type CustomerImportMapping, type CustomerImportSheet,
} from "@/app/lib/customer-import";
import ValidatedInput from "@/app/components/validated-input";
import Modal from "@/app/components/modal";

type ReviewRow = { sourceRow: number; draft: CustomerDraft; included: boolean };
type ReviewStatus = { details: CustomerDetails | null; error: string | null; duplicate: string | null };
type PreviewResponse = { fileName: string; sheets: CustomerImportSheet[] };
type ServerDuplicate = { sourceRow: number; customerId: number | null; displayName: string };
const PAGE_SIZE = 20;

function isPreviewResponse(value: unknown): value is PreviewResponse {
  return typeof value === "object" && value !== null
    && typeof (value as Record<string, unknown>).fileName === "string"
    && Array.isArray((value as Record<string, unknown>).sheets);
}

function isServerDuplicate(value: unknown): value is ServerDuplicate {
  return typeof value === "object" && value !== null
    && typeof (value as Record<string, unknown>).sourceRow === "number"
    && typeof (value as Record<string, unknown>).displayName === "string";
}

function duplicateKeys(customer: Pick<CustomerDetails, "firstName" | "lastName" | "companyName" | "email" | "phone">): string[] {
  const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
  const name = customer.companyName?.trim() || [customer.firstName, customer.lastName].filter(Boolean).join(" ");
  const keys = name ? [`name:${normalize(name)}`] : [];
  if (customer.email) keys.push(`email:${normalize(customer.email)}`);
  const phone = customer.phone?.replace(/\D/g, "");
  if (phone) keys.push(`phone:${phone}`);
  return keys;
}

function rowStatuses(rows: ReviewRow[], customers: Customer[], serverDuplicates: ServerDuplicate[]): ReviewStatus[] {
  const existing = new Map<string, string>();
  for (const customer of customers) {
    for (const key of duplicateKeys(customer)) existing.set(key, customerLabel(customer));
  }
  const seenInFile = new Map<string, number>();
  const serverMatches = new Map(serverDuplicates.map((duplicate) => [duplicate.sourceRow, duplicate.displayName]));
  return rows.map((row) => {
    let details: CustomerDetails;
    try {
      details = parseCustomerDetails(row.draft);
    } catch (error) {
      return { details: null, error: error instanceof Error ? error.message : "Correct this customer row.", duplicate: null };
    }
    let duplicate = serverMatches.get(row.sourceRow) ?? null;
    for (const key of duplicateKeys(details)) {
      if (!duplicate && existing.has(key)) duplicate = `${existing.get(key)} (existing customer)`;
      if (!duplicate && seenInFile.has(key)) duplicate = `Row ${seenInFile.get(key)} in this file`;
    }
    for (const key of duplicateKeys(details)) {
      if (!seenInFile.has(key)) seenInFile.set(key, row.sourceRow);
    }
    return { details, error: null, duplicate };
  });
}

function rowsForSheet(sheet: CustomerImportSheet, headerRow: number, mapping: CustomerImportMapping): ReviewRow[] {
  const headerIndex = sheet.rows.findIndex((row) => row.sourceRow === headerRow);
  return sheet.rows.slice(headerIndex + 1).map((row) => ({
    sourceRow: row.sourceRow,
    draft: mapCustomerImportRow(row.values, mapping),
    included: true,
  }));
}

export default function CustomerImportDialog({ customers, onClose, onImported }: {
  customers: Customer[];
  onClose: () => void;
  onImported: (count: number) => void;
}) {
  const [fileName, setFileName] = useState("");
  const [sheets, setSheets] = useState<CustomerImportSheet[]>([]);
  const [sheetName, setSheetName] = useState("");
  const [headerRow, setHeaderRow] = useState<number | null>(null);
  const [mapping, setMapping] = useState<CustomerImportMapping>({});
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [serverDuplicates, setServerDuplicates] = useState<ServerDuplicate[]>([]);
  const [editingRow, setEditingRow] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<CustomerDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  const selectedSheet = sheets.find((sheet) => sheet.name === sheetName) ?? null;
  const headers = selectedSheet?.rows.find((row) => row.sourceRow === headerRow)?.values ?? [];
  const statuses = useMemo(() => rowStatuses(rows, customers, serverDuplicates), [rows, customers, serverDuplicates]);
  const readyCount = statuses.filter((status, index) => rows[index].included && status.details && !status.duplicate).length;
  const issueCount = statuses.filter((status) => status.error !== null).length;
  const duplicateCount = statuses.filter((status) => status.duplicate !== null).length;
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const visibleRows = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const fieldDescriptors = CUSTOMER_FIELD_GROUPS.flatMap((group) => group.fields.map((field) => ({ ...field, group: group.title })));

  function chooseSheet(sheet: CustomerImportSheet) {
    const header = sheet.rows[0];
    if (!header) return;
    const nextMapping = inferCustomerImportMapping(header.values);
    setSheetName(sheet.name);
    setHeaderRow(header.sourceRow);
    setMapping(nextMapping);
    setRows(rowsForSheet(sheet, header.sourceRow, nextMapping));
    setServerDuplicates([]);
    setPage(0);
    setError(null);
  }

  async function uploadFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    setFileName(file.name);
    setRows([]);
    setSheets([]);
    setSheetName("");
    setHeaderRow(null);
    setServerDuplicates([]);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch("/api/finances/customers/import", { method: "POST", body: form });
      const result: unknown = await response.json();
      if (!response.ok) {
        const message = typeof result === "object" && result !== null && "error" in result && typeof result.error === "string"
          ? result.error : "Unable to read this file.";
        throw new Error(message);
      }
      if (!isPreviewResponse(result)) throw new Error("The file preview response was invalid.");
      setFileName(result.fileName);
      setSheets(result.sheets);
      if (result.sheets[0]) chooseSheet(result.sheets[0]);
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : "Unable to read this file.");
    } finally {
      setBusy(false);
      event.target.value = "";
    }
  }

  function changeSheet(name: string) {
    const sheet = sheets.find((item) => item.name === name);
    if (sheet) chooseSheet(sheet);
  }

  function changeHeaderRow(sourceRow: number) {
    if (!selectedSheet) return;
    const header = selectedSheet.rows.find((row) => row.sourceRow === sourceRow);
    if (!header) return;
    const nextMapping = inferCustomerImportMapping(header.values);
    setHeaderRow(sourceRow);
    setMapping(nextMapping);
    setRows(rowsForSheet(selectedSheet, sourceRow, nextMapping));
    setServerDuplicates([]);
    setPage(0);
    setError(null);
  }

  function changeMapping(field: keyof CustomerDraft, value: string) {
    if (!selectedSheet || headerRow === null) return;
    const nextMapping = { ...mapping };
    if (value === "") delete nextMapping[field];
    else nextMapping[field] = Number(value);
    setMapping(nextMapping);
    setRows(rowsForSheet(selectedSheet, headerRow, nextMapping));
    setServerDuplicates([]);
    setPage(0);
    setError(null);
  }

  function toggleIncluded(sourceRow: number, included: boolean) {
    setRows((current) => current.map((row) => row.sourceRow === sourceRow ? { ...row, included } : row));
  }

  function openEdit(row: ReviewRow) {
    setEditingRow(row.sourceRow);
    setEditDraft({ ...row.draft });
    setError(null);
  }

  function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editDraft || editingRow === null) return;
    try {
      const normalized = customerToDraft(parseCustomerDetails(editDraft));
      setRows((current) => current.map((row) => row.sourceRow === editingRow ? { ...row, draft: normalized } : row));
      setServerDuplicates((current) => current.filter((duplicate) => duplicate.sourceRow !== editingRow));
      setEditingRow(null);
      setEditDraft(null);
    } catch (editError) {
      setError(editError instanceof Error ? editError.message : "Correct the customer details.");
    }
  }

  async function importRows() {
    const importRows = rows.flatMap((row, index) => {
      const status = statuses[index];
      return row.included && status.details && !status.duplicate
        ? [{ sourceRow: row.sourceRow, customer: status.details }]
        : [];
    });
    if (!importRows.length) {
      setError("Select at least one valid, non-duplicate row to import.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/finances/customers/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows: importRows }),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        if (typeof result === "object" && result !== null && "duplicates" in result && Array.isArray(result.duplicates)) {
          const duplicates = result.duplicates.filter(isServerDuplicate);
          if (duplicates.length) setServerDuplicates(duplicates);
        }
        const message = typeof result === "object" && result !== null && "error" in result && typeof result.error === "string"
          ? result.error : "Unable to import customers.";
        throw new Error(message);
      }
      const count = typeof result === "object" && result !== null && "importedCount" in result && typeof result.importedCount === "number"
        ? result.importedCount : importRows.length;
      onImported(count);
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "Unable to import customers.");
    } finally {
      setBusy(false);
    }
  }

  const editingIndex = editingRow === null ? -1 : rows.findIndex((row) => row.sourceRow === editingRow);
  const editStatus = editingIndex < 0 ? null : statuses[editingIndex];

  return (
    <Modal titleId="customerFileImportTitle" title="Import customers from a file" eyebrow="CUSTOMER MIGRATION"
      onClose={() => { if (!busy) onClose(); }} closeDisabled={busy} className="customerImportDialog">
      <p className="financeImportHint">Upload a CSV, XLSX, or searchable PDF customer table. Choose the worksheet or header row and match columns to customer fields, then review and correct rows before importing. Nothing is saved until you confirm.</p>
      <div className="financeImportFields">
        <label className="financeImportField">Customer file
          <input type="file" accept=".csv,.xlsx,.pdf" disabled={busy} onChange={(event) => void uploadFile(event)} />
        </label>
        <p className="financeImportHint"><a href="/templates/customer-import.csv" download>Download the customer CSV template</a>. Files are limited to 10 MB and 1,000 customer rows; PDFs are also limited to 100 pages. PDFs must contain selectable text and a recognizable customer-table header; scanned PDFs require OCR and are not supported yet.</p>
      </div>
      {fileName && <p className="projectCostHint">File: <strong>{fileName}</strong></p>}
      {sheets.length > 1 && <label className="financeImportField">Worksheet
        <select value={sheetName} disabled={busy} onChange={(event) => changeSheet(event.target.value)}>
          {sheets.map((sheet) => <option key={sheet.name} value={sheet.name}>{sheet.name}</option>)}
        </select>
      </label>}
      {selectedSheet && headerRow !== null && <>
        <div className="customerImportMappingHeader">
          <label className="financeImportField">Header row
            <select value={headerRow} disabled={busy} onChange={(event) => changeHeaderRow(Number(event.target.value))}>
              {selectedSheet.rows.slice(0, 10).map((row) => <option key={row.sourceRow} value={row.sourceRow}>
                Row {row.sourceRow}: {row.values.filter(Boolean).join(" · ").slice(0, 100)}
              </option>)}
            </select>
          </label>
          <p>Unmapped fields stay blank. Use the row editor to correct individual records.</p>
        </div>
        <div className="customerImportMappingGrid">
          {fieldDescriptors.map((field) => <label className="financeImportField" key={field.key}>
            {field.group}: {field.label}{field.required ? " *" : ""}
            <select value={mapping[field.key] ?? ""} disabled={busy} onChange={(event) => changeMapping(field.key, event.target.value)}>
              <option value="">Not mapped</option>
              {headers.map((header, index) => <option key={`${index}-${header}`} value={index}>{header || `Column ${index + 1}`}</option>)}
            </select>
          </label>)}
        </div>
        <div className="customerImportReviewHeader">
          <strong>{rows.length} row(s)</strong>
          <span>{readyCount} ready · {issueCount} need correction · {duplicateCount} possible duplicates</span>
        </div>
        <div className="customerImportTableWrapper" role="region" aria-label="Customer import preview" tabIndex={0}>
          <table className="invoiceTable customerImportTable">
            <thead><tr><th>Import</th><th>Source row</th><th>Contact</th><th>Company</th><th>Email</th><th>Phone</th><th>Review status</th><th>Action</th></tr></thead>
            <tbody>{visibleRows.map((row) => {
              const index = rows.findIndex((item) => item.sourceRow === row.sourceRow);
              const status = statuses[index];
              return <tr key={row.sourceRow}>
                <td><input type="checkbox" aria-label={`Include source row ${row.sourceRow}`} checked={row.included && Boolean(status.details) && !status.duplicate}
                  disabled={busy || !status.details || Boolean(status.duplicate)} onChange={(event) => toggleIncluded(row.sourceRow, event.target.checked)} /></td>
                <td>{row.sourceRow}</td>
                <td>{[row.draft.firstName, row.draft.lastName].filter(Boolean).join(" ") || "—"}</td>
                <td>{row.draft.companyName || "—"}</td>
                <td>{row.draft.email || "—"}</td>
                <td>{row.draft.phone || "—"}</td>
                <td>{status.error ?? (status.duplicate ? `Possible duplicate: ${status.duplicate}` : row.included ? "Ready" : "Skipped")}</td>
                <td><button type="button" className="estimateTextAction" disabled={busy} onClick={() => openEdit(row)}>Edit row</button></td>
              </tr>;
            })}
              {visibleRows.length === 0 && <tr><td colSpan={8} className="invoiceNoResults">Choose a file with customer rows below its header.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="financeImportActions customerImportPagination">
          <button type="button" className="financeImportCancel" disabled={busy || page === 0} onClick={() => setPage((current) => current - 1)}>Previous</button>
          <span>Page {page + 1} of {pageCount}</span>
          <button type="button" className="financeImportCancel" disabled={busy || page + 1 >= pageCount} onClick={() => setPage((current) => current + 1)}>Next</button>
        </div>
      </>}
      {error && <p className="financeImportError" role="alert">{error}</p>}
      <div className="financeImportActions">
        <button type="button" className="financeImportCancel" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="financeImportSubmit" disabled={busy || readyCount === 0} onClick={() => void importRows()}>
          {busy ? "Working..." : `Import ${readyCount} customer${readyCount === 1 ? "" : "s"}`}
        </button>
      </div>
      {editDraft && editingRow !== null && <Modal titleId="customerImportEditTitle" title={`Correct customer row ${editingRow}`}
        eyebrow="IMPORT PREVIEW" onClose={() => { if (!busy) { setEditingRow(null); setEditDraft(null); } }} closeDisabled={busy}>
        <form onSubmit={saveEdit}>
          {CUSTOMER_FIELD_GROUPS.map((group) => <fieldset className="financeImportGroup" key={group.title}>
            <legend>{group.title}</legend>
            <div className="financeImportFields">{group.fields.map((field) => <label className="financeImportField" key={field.key}>
              {field.label}{field.required ? " *" : ""}
              <ValidatedInput field={field.key} type={field.type ?? "text"} value={editDraft[field.key]} required={field.required}
                maxLength={field.maxLength} disabled={busy}
                onChange={(event) => setEditDraft((current) => current ? { ...current, [field.key]: event.target.value } : current)} />
            </label>)}</div>
          </fieldset>)}
          {editStatus?.duplicate && <p className="financeImportHint" role="status">Possible duplicate: {editStatus.duplicate}. Duplicate rows are skipped by the file importer.</p>}
          {error && <p className="financeImportError" role="alert">{error}</p>}
          <div className="financeImportActions">
            <button type="button" className="financeImportCancel" disabled={busy} onClick={() => { setEditingRow(null); setEditDraft(null); }}>Cancel</button>
            <button type="submit" className="financeImportSubmit" disabled={busy}>Apply corrections</button>
          </div>
        </form>
      </Modal>}
    </Modal>
  );
}
