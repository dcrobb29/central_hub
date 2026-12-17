import { NextRequest, NextResponse } from "next/server";
import {
  CustomerError, CustomerImportDuplicateError, importNewCustomers,
  type CustomerImportRow,
} from "@/app/lib/customers";
import {
  CustomerImportFileError, MAX_CUSTOMER_IMPORT_FILE_BYTES, MAX_CUSTOMER_IMPORT_ROWS, parseCustomerImportFile,
} from "@/app/lib/customer-import-file";
import { parseCustomerDetails } from "@/app/lib/customer-fields";
import { ProjectAccessError, requireProjectSession } from "@/app/lib/project-access";
import { describeValidationError, ValidationError } from "@/app/lib/validation";

async function previewFile(file: File) {
  if (file.size === 0 || file.size > MAX_CUSTOMER_IMPORT_FILE_BYTES) {
    throw new CustomerImportFileError("Choose a non-empty CSV, XLSX, or searchable PDF no larger than 10 MB.");
  }
  const extension = file.name.toLocaleLowerCase().split(".").pop();
  if (extension !== "csv" && extension !== "xlsx" && extension !== "pdf") {
    throw new CustomerImportFileError("Only CSV, XLSX, and searchable PDF files are supported in this import.");
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  return { fileName: file.name, sheets: await parseCustomerImportFile(file.name, buffer) };
}

function parseImportRows(body: unknown): CustomerImportRow[] {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ValidationError("invalid");
  const input = body as Record<string, unknown>;
  if (!Array.isArray(input.rows) || input.rows.length === 0 || input.rows.length > MAX_CUSTOMER_IMPORT_ROWS) {
    throw new CustomerError(`Import between 1 and ${MAX_CUSTOMER_IMPORT_ROWS} customer rows at a time.`);
  }
  const rows: CustomerImportRow[] = [];
  const errors: Array<{ sourceRow: number | null; error: string }> = [];
  const seenRows = new Set<number>();
  for (const [index, rawRow] of input.rows.entries()) {
    const record = typeof rawRow === "object" && rawRow !== null && !Array.isArray(rawRow)
      ? rawRow as Record<string, unknown>
      : null;
    const sourceRow = record?.sourceRow;
    if (typeof sourceRow !== "number" || !Number.isSafeInteger(sourceRow) || sourceRow < 1) {
      errors.push({ sourceRow: null, error: `Import row ${index + 1} has an invalid source row number.` });
      continue;
    }
    if (seenRows.has(sourceRow)) {
      errors.push({ sourceRow, error: "Source row numbers must be unique." });
      continue;
    }
    seenRows.add(sourceRow);
    try {
      rows.push({ sourceRow, customer: parseCustomerDetails(record?.customer) });
    } catch (error) {
      errors.push({ sourceRow, error: error instanceof ValidationError ? describeValidationError(error) : "Enter valid customer details." });
    }
  }
  if (errors.length) {
    const error = new CustomerError("Correct the invalid customer rows before importing.");
    Object.assign(error, { rowErrors: errors });
    throw error;
  }
  return rows;
}

export async function POST(request: NextRequest) {
  let organizationId: number;
  try {
    organizationId = (await requireProjectSession(request, "finances.write")).organization.organizationId;
  } catch (error) {
    if (error instanceof ProjectAccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }

  try {
    if (request.headers.get("content-type")?.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) throw new CustomerImportFileError("Choose a CSV, XLSX, or searchable PDF file.");
      return NextResponse.json(await previewFile(file));
    }

    if (!request.headers.get("content-type")?.includes("application/json")) {
      return NextResponse.json({ error: "Upload a CSV, XLSX, or searchable PDF file or submit reviewed customer rows." }, { status: 415 });
    }
    const body: unknown = await request.json();
    const rows = parseImportRows(body);
    return NextResponse.json({ importedCount: await importNewCustomers(rows, organizationId) }, { status: 201 });
  } catch (error) {
    if (error instanceof CustomerImportDuplicateError) {
      return NextResponse.json({ error: error.message, duplicates: error.duplicates }, { status: 409 });
    }
    if (error instanceof ProjectAccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof ValidationError) return NextResponse.json({ error: describeValidationError(error) }, { status: 400 });
    if (error instanceof CustomerImportFileError) return NextResponse.json({ error: error.message }, { status: 400 });
    if (error instanceof CustomerError) {
      const rowErrors = "rowErrors" in error ? error.rowErrors : undefined;
      return NextResponse.json({ error: error.message, rowErrors }, { status: 400 });
    }
    console.error("Customer file import failed", error);
    return NextResponse.json({ error: "Unable to import customers. Check the database connection and permissions." }, { status: 500 });
  }
}
