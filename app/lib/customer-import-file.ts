import { Readable } from "node:stream";
import ExcelJS from "exceljs";
import { getDocument, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { inferCustomerImportMapping, type CustomerImportSheet, type CustomerImportSheetRow } from "./customer-import";

export const MAX_CUSTOMER_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_CUSTOMER_IMPORT_ROWS = 1000;
const MAX_COLUMNS = 50;
const MAX_SHEETS = 10;
const MAX_PDF_PAGES = 100;
const MAX_PDF_TEXT_ITEMS = 50_000;

export class CustomerImportFileError extends Error {}

type PdfTextItem = { str: string; transform: number[]; width: number };
type PositionedText = { text: string; x: number; y: number; width: number };
type TextRow = { y: number; items: PositionedText[] };
type PdfColumn = { header: string; x: number; endX: number };

function cellText(cell: ExcelJS.Cell): string {
  const text = cell.text || (cell.value == null ? "" : String(cell.value));
  return text.replace(/^\uFEFF/, "");
}

function isPdfTextItem(value: unknown): value is PdfTextItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return typeof item.str === "string"
    && Array.isArray(item.transform)
    && item.transform.length >= 6
    && Number.isFinite(item.transform[4])
    && Number.isFinite(item.transform[5])
    && typeof item.width === "number"
    && Number.isFinite(item.width);
}

function groupPdfTextRows(items: unknown[]): TextRow[] {
  const positioned: PositionedText[] = [];
  for (const item of items) {
    if (!isPdfTextItem(item)) continue;
    const text = item.str.replace(/\s+/g, " ").trim();
    if (!text) continue;
    positioned.push({ text, x: item.transform[4], y: item.transform[5], width: item.width });
  }
  positioned.sort((left, right) => right.y - left.y || left.x - right.x);

  const rows: TextRow[] = [];
  for (const item of positioned) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row.y - item.y) <= 3) row.items.push(item);
    else rows.push({ y: item.y, items: [item] });
  }
  return rows;
}

function pdfColumns(row: TextRow): PdfColumn[] {
  const columns: PdfColumn[] = [];
  for (const item of row.items) {
    const previous = columns[columns.length - 1];
    if (previous && item.x - previous.endX <= 8) {
      previous.header = `${previous.header} ${item.text}`.trim();
      previous.endX = Math.max(previous.endX, item.x + item.width);
    } else {
      columns.push({ header: item.text, x: item.x, endX: item.x + item.width });
    }
  }
  return columns;
}

function isCustomerTableHeader(columns: PdfColumn[]): boolean {
  const mapping = inferCustomerImportMapping(columns.map((column) => column.header));
  return mapping.firstName !== undefined && Object.keys(mapping).length >= 2;
}

function normalizePdfHeader(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
}

function matchesPdfHeader(row: TextRow, columns: PdfColumn[]): boolean {
  const candidate = pdfColumns(row);
  return candidate.length === columns.length
    && candidate.every((column, index) => normalizePdfHeader(column.header) === normalizePdfHeader(columns[index].header));
}

function mapPdfTextRow(row: TextRow, columns: PdfColumn[]): string[] {
  const values = Array.from({ length: columns.length }, () => "");
  for (const item of row.items) {
    let columnIndex = 0;
    for (let index = 1; index < columns.length; index += 1) {
      const boundary = (columns[index - 1].x + columns[index].x) / 2;
      if (item.x < boundary) break;
      columnIndex = index;
    }
    values[columnIndex] = values[columnIndex] ? `${values[columnIndex]} ${item.text}` : item.text;
  }
  return values;
}

async function parseCustomerPdf(buffer: Buffer): Promise<CustomerImportSheet[]> {
  let loadingTask: ReturnType<typeof getDocument> | undefined;
  try {
    loadingTask = getDocument({
      data: Uint8Array.from(buffer),
      useSystemFonts: true,
    });
    const document: PDFDocumentProxy = await loadingTask.promise;
    if (document.numPages > MAX_PDF_PAGES) {
      throw new CustomerImportFileError(`Choose a PDF with no more than ${MAX_PDF_PAGES} pages.`);
    }

    let textItemCount = 0;
    let columns: PdfColumn[] | null = null;
    const rows: CustomerImportSheetRow[] = [];

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      textItemCount += content.items.length;
      if (textItemCount > MAX_PDF_TEXT_ITEMS) {
        throw new CustomerImportFileError("This PDF contains too much text to safely preview.");
      }

      const textRows = groupPdfTextRows(content.items);
      if (!columns) {
        const headerIndex = textRows.findIndex((row) => isCustomerTableHeader(pdfColumns(row)));
        if (headerIndex === -1) continue;
        columns = pdfColumns(textRows[headerIndex]);
        if (columns.length > MAX_COLUMNS) {
          throw new CustomerImportFileError(`PDF customer tables may have no more than ${MAX_COLUMNS} columns.`);
        }
        rows.push({ sourceRow: 1, values: columns.map((column) => column.header) });
        for (const row of textRows.slice(headerIndex + 1)) {
          const values = mapPdfTextRow(row, columns);
          if (values.some((value) => value.trim() !== "")) rows.push({ sourceRow: rows.length + 1, values });
        }
        continue;
      }

      const repeatedHeaderIndex = textRows.findIndex((row) => matchesPdfHeader(row, columns!));
      const dataRows = repeatedHeaderIndex === -1 ? textRows : textRows.slice(repeatedHeaderIndex + 1);
      for (const row of dataRows) {
        const values = mapPdfTextRow(row, columns);
        if (values.some((value) => value.trim() !== "")) rows.push({ sourceRow: rows.length + 1, values });
      }
      if (rows.length - 1 > MAX_CUSTOMER_IMPORT_ROWS) {
        throw new CustomerImportFileError(`PDF customer lists may have no more than ${MAX_CUSTOMER_IMPORT_ROWS} data rows.`);
      }
    }

    if (textItemCount === 0) {
      throw new CustomerImportFileError("This PDF has no selectable text. Scanned PDFs require OCR, which is not supported yet.");
    }
    if (!columns || rows.length === 0) {
      throw new CustomerImportFileError("No searchable customer table with a recognizable header row was found in this PDF.");
    }
    if (rows.length - 1 > MAX_CUSTOMER_IMPORT_ROWS) {
      throw new CustomerImportFileError(`PDF customer lists may have no more than ${MAX_CUSTOMER_IMPORT_ROWS} data rows.`);
    }
    return [{ name: "PDF customer list", rows }];
  } catch (error) {
    if (error instanceof CustomerImportFileError) throw error;
    throw new CustomerImportFileError("The PDF could not be read. Check that it is a valid, text-searchable PDF.");
  } finally {
    if (loadingTask) await loadingTask.destroy();
  }
}

function serializeSheet(sheet: ExcelJS.Worksheet): CustomerImportSheet {
  if (sheet.rowCount > MAX_CUSTOMER_IMPORT_ROWS + 1) {
    throw new CustomerImportFileError(`Worksheet "${sheet.name}" exceeds ${MAX_CUSTOMER_IMPORT_ROWS} data rows.`);
  }
  if (sheet.columnCount > MAX_COLUMNS) {
    throw new CustomerImportFileError(`Worksheet "${sheet.name}" exceeds ${MAX_COLUMNS} columns.`);
  }
  const rows: CustomerImportSheet["rows"] = [];
  for (let rowNumber = 1; rowNumber <= sheet.rowCount; rowNumber++) {
    const row = sheet.getRow(rowNumber);
    const values = Array.from({ length: sheet.columnCount }, (_, index) => cellText(row.getCell(index + 1)));
    if (values.some((value) => value.trim() !== "")) rows.push({ sourceRow: rowNumber, values });
  }
  return { name: sheet.name, rows };
}

export async function parseCustomerImportFile(fileName: string, buffer: Buffer): Promise<CustomerImportSheet[]> {
  if (buffer.length === 0 || buffer.length > MAX_CUSTOMER_IMPORT_FILE_BYTES) {
    throw new CustomerImportFileError("Choose a non-empty CSV, XLSX, or searchable PDF no larger than 10 MB.");
  }
  const extension = fileName.toLocaleLowerCase().split(".").pop();
  if (extension === "pdf") return parseCustomerPdf(buffer);
  if (extension !== "csv" && extension !== "xlsx") {
    throw new CustomerImportFileError("Only CSV, XLSX, and searchable PDF files are supported in this import.");
  }

  const workbook = new ExcelJS.Workbook();
  try {
    if (extension === "xlsx") await workbook.xlsx.read(Readable.from([buffer]));
    else await workbook.csv.read(Readable.from([buffer]));
  } catch {
    throw new CustomerImportFileError("The file could not be read. Check that it is a valid CSV or XLSX workbook.");
  }
  if (workbook.worksheets.length === 0) throw new CustomerImportFileError("The workbook has no worksheets.");
  if (workbook.worksheets.length > MAX_SHEETS) throw new CustomerImportFileError(`Choose a workbook with no more than ${MAX_SHEETS} worksheets.`);
  const sheets = workbook.worksheets.map(serializeSheet).filter((sheet) => sheet.rows.length > 0);
  if (sheets.length === 0) throw new CustomerImportFileError("The file has no non-empty rows.");
  return sheets;
}
