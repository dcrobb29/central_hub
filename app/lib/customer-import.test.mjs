import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { test } from "node:test";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/app/lib/")) return nextResolve(new URL(`./${specifier.slice("@/app/lib/".length)}.ts`, import.meta.url).href, context);
    if (specifier.startsWith("./") && !/\.[^/]+$/.test(specifier) && context.parentURL?.includes("/app/lib/")) {
      return nextResolve(new URL(`${specifier}.ts`, context.parentURL).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { inferCustomerImportMapping, mapCustomerImportRow } = await import("./customer-import.ts");
const { parseCustomerImportFile } = await import("./customer-import-file.ts");

function makePdf(pages) {
  const document = new PDFDocument({ size: "LETTER", margin: 0 });
  const chunks = [];
  const result = new Promise((resolve, reject) => {
    document.on("data", (chunk) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
  });
  pages.forEach((rows, pageIndex) => {
    if (pageIndex > 0) document.addPage({ size: "LETTER", margin: 0 });
    document.fontSize(10).font("Helvetica");
    document.text("First Name", 40, 40);
    document.text("Email", 220, 40);
    rows.forEach(([firstName, email], index) => {
      document.text(firstName, 40, 70 + index * 24);
      document.text(email, 220, 70 + index * 24);
    });
  });
  document.end();
  return result;
}

test("customer import maps common headers and preserves blank optional fields", () => {
  const headers = ["Email Address", "Company Name", "First / contact name", "Billing ZIP"];
  const mapping = inferCustomerImportMapping(headers);
  assert.deepEqual(mapping, { firstName: 2, companyName: 1, email: 0, billingAddressZip: 3 });
  assert.deepEqual(mapCustomerImportRow(["hello@example.com", "Example Co", "Lee", "02110"], mapping), {
    firstName: "Lee", lastName: "", companyName: "Example Co", email: "hello@example.com", phone: "",
    billingAddressLine1: "", billingAddressLine2: "", billingAddressCity: "", billingAddressState: "", billingAddressZip: "02110",
    shippingAddressLine1: "", shippingAddressLine2: "", shippingAddressCity: "", shippingAddressState: "", shippingAddressZip: "",
  });
});

test("customer import reads CSV and XLSX worksheets with source row numbers", async () => {
  const csv = await parseCustomerImportFile("customers.csv", Buffer.from("First / contact name,Company,Email\r\nTaylor,Sample LLC,taylor@example.com\r\n"));
  assert.equal(csv[0].name, "sheet1");
  assert.deepEqual(csv[0].rows, [
    { sourceRow: 1, values: ["First / contact name", "Company", "Email"] },
    { sourceRow: 2, values: ["Taylor", "Sample LLC", "taylor@example.com"] },
  ]);

  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Client list").addRows([
    ["Contact Name", "Company"],
    ["Morgan", "Northwind"],
  ]);
  const xlsx = await parseCustomerImportFile("customers.xlsx", Buffer.from(await workbook.xlsx.writeBuffer()));
  assert.equal(xlsx[0].name, "Client list");
  assert.equal(xlsx[0].rows[1].sourceRow, 2);
  assert.deepEqual(xlsx[0].rows[1].values, ["Morgan", "Northwind"]);
});

test("customer import extracts searchable PDF tables and combines pages", async () => {
  const digitalPdf = await readFile(new URL("../../sample-imports/customers/pdf-examples/customer-directory-digital.pdf", import.meta.url));
  const parsed = await parseCustomerImportFile("directory.pdf", digitalPdf);
  assert.equal(parsed[0].name, "PDF customer list");
  assert.deepEqual(parsed[0].rows[0].values, ["First name", "Last name", "Company", "Email", "Phone", "Billing city", "State", "ZIP"]);
  assert.deepEqual(parsed[0].rows[4].values, ["Emery", "Lopez", "West Fork Electrical", "emery.lopez@westfork.example", "617-555-0156", "Boston", "MA", "02110"]);

  const multipagePdf = await makePdf([
    [["Taylor", "taylor@example.com"]],
    [["Morgan", "morgan@example.com"]],
  ]);
  const multipage = await parseCustomerImportFile("directory.pdf", multipagePdf);
  assert.deepEqual(multipage[0].rows, [
    { sourceRow: 1, values: ["First Name", "Email"] },
    { sourceRow: 2, values: ["Taylor", "taylor@example.com"] },
    { sourceRow: 3, values: ["Morgan", "morgan@example.com"] },
  ]);
});

test("customer import explains that image-only PDFs need OCR", async () => {
  const scannedPdf = await readFile(new URL("../../sample-imports/customers/pdf-examples/customer-directory-image-only.pdf", import.meta.url));
  await assert.rejects(() => parseCustomerImportFile("directory.pdf", scannedPdf), /no selectable text.*OCR/i);
  await assert.rejects(() => parseCustomerImportFile("broken.pdf", Buffer.from("not a PDF")), /valid, text-searchable PDF/);
});

test("customer import rejects unsupported file types and oversized input", async () => {
  await assert.rejects(() => parseCustomerImportFile("customers.xls", Buffer.from("data")), /Only CSV, XLSX, and searchable PDF/);
  await assert.rejects(() => parseCustomerImportFile("customers.json", Buffer.from("data")), /Only CSV, XLSX, and searchable PDF/);
  await assert.rejects(() => parseCustomerImportFile("customers.csv", Buffer.alloc(10 * 1024 * 1024 + 1)), /10 MB/);
});
