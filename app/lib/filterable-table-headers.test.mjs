import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith("/components/filterable-table-header-cell.tsx")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const { FilterableTableHeaders } = await import("../components/filterable-table-header-cell.tsx");
const columns = [{ key: "name", label: "Name" }, { key: "amount", label: "Amount" }, { key: "status", label: "Status" }];

test("shared headers display the active sort and filter for the correct column", () => {
  const controls = { sort: { key: "amount", direction: "desc" }, columnFilters: { amount: "20" },
    openFilter: "amount", toggleSort() {}, setOpenFilter() {}, setColumnFilters() {} };
  const html = renderToStaticMarkup(React.createElement("table", null,
    React.createElement("thead", null, React.createElement("tr", null,
      React.createElement(FilterableTableHeaders, { columns, idPrefix: "invoice", controls })))));
  assert.match(html, /aria-sort="descending"/);
  assert.match(html, /aria-controls="invoice-filter-amount"/);
  assert.match(html, /id="invoice-filter-amount" class="invoiceFilterPopover invoiceFilterPopoverRight"/);
  assert.match(html, /value="20"/);
});

test("shared header actions update only the selected sort and filter", () => {
  let openFilter = null;
  let filters = { name: "existing" };
  let sorted;
  const controls = { sort: null, columnFilters: filters, openFilter,
    toggleSort(key) { sorted = key; },
    setOpenFilter(update) { openFilter = update(openFilter); },
    setColumnFilters(update) { filters = update(filters); } };
  const amount = FilterableTableHeaders({ columns, idPrefix: "test", controls })[1].props;
  amount.onToggleSort();
  assert.equal(sorted, "amount");
  amount.onToggleFilter();
  assert.equal(openFilter, "amount");
  amount.onToggleFilter();
  assert.equal(openFilter, null);
  amount.onFilterChange("20");
  assert.deepEqual(filters, { name: "existing", amount: "20" });
  amount.onClearFilter();
  assert.deepEqual(filters, { name: "existing", amount: "" });
});
