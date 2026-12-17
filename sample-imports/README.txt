Central Hub sample import files
===============================

All names, businesses, addresses, phone numbers, and records in this folder are
fictional training data. The accounting- and CRM-style CSVs are illustrative
examples, not official or guaranteed-to-match exports from any software vendor.
They were created locally instead of reusing vendor files or real customer data.

Current customer importer
-------------------------
The customer importer accepts CSV, XLSX, and searchable PDFs containing a
customer table with recognizable headers. It does not parse scanned PDFs or
invoice PDFs; OCR and invoice parsing are not implemented.

customers\customer-template-sample.csv
  Clean CSV using the Central Hub template headings.

customers\customer-template-sample.xlsx
  Clean XLSX using the same headings. ZIP codes are stored as text so leading
  zeros are preserved during import.

customers\quickbooks-style-contact-export.csv
  Accounting-app-style headings with extra fields that can be left unmapped.

customers\xero-style-contact-export.csv
  Contact-export-style headings. Some PO/SA address columns may need manual
  mapping in the import dialog.

customers\crm-export-with-preamble.csv
  CRM-style fields and a title row above the headers. Select row 2 as the
  header row in the import dialog.

customers\regional-customer-review.xlsx
  Two worksheets, title rows, and review cases: a duplicate, a missing first
  name, and an invalid phone. The East Division sheet uses alternate address
  headings that may require manual mapping.

customers\pdf-examples\customer-directory-digital.pdf
  Searchable customer-directory report with fictional contact and address data.
  This is the PDF sample currently accepted by the customer importer.

customers\pdf-examples\customer-directory-image-only.pdf
  Image-only scanned-style directory for future OCR testing; the current
  importer reports that OCR is required.

Future-format examples
----------------------
These are not accepted by the current customer importer.

future-formats\customer-list-example.json
  A fictional nested contact-data export.

future-formats\sample-supplier-invoice.pdf
  A text-based fictional supplier invoice for a future bill/PDF-import workflow.
