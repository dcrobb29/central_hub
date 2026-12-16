import PDFDocument from "pdfkit";
import type { EstimateDetails, EstimateLine } from "@/app/lib/estimates";
import { calculateEstimate } from "@/app/lib/estimate-pricing";
import { renderCustomerNotes } from "@/app/lib/pdf-customer-notes";
import { describeRecurrence, resolveRecurrencePlan, recurrenceForecast } from "@/app/lib/recurrence";
import type { ContractChange } from "@/app/lib/contract-changes";

const money = (value: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);

const LINE_TYPE_LABELS: Record<EstimateLine["lineType"], string> = {
  Material: "Materials",
  Labor: "Labor",
  Equipment: "Equipment",
};

type LineGroup = {
  title: string | null;
  indexes: number[];
};
export type EstimatePdfAlternate = {
  code: string; title: string; status: string; value: number; notes: string | null;
  lines: {description: string; scopeName: string | null; operation: "Add" | "Deduct";
    quantity: number; unitName: string | null; sellAmount: number}[];
};
export function includeAlternateInEstimatePdf(change: Pick<ContractChange, "kind" | "status">): boolean {
  return change.kind === "Alternate" && ["Draft", "Proposed", "Approved"].includes(change.status);
}

// Customer-facing export: customer notes and sell prices only, never internal notes or cost breakdowns.
export function renderEstimatePdf(estimate: EstimateDetails, alternates: EstimatePdfAlternate[]=[]): Promise<Buffer> {
  const pricing = calculateEstimate({
    markupMode: estimate.markupMode,
    estimateMarkupPercent: estimate.estimateMarkupPercent,
    taxPercent: estimate.taxPercent,
    roundingIncrement: estimate.roundingIncrement,
    lines: estimate.lines,
  });

  // Quantity and unit always travel together as one toggle — a unit alone isn't useful.
  const showLineItems = estimate.showQuantities || estimate.showLineTotals;

  // Scope visibility is its own toggle (internal grouping can stay invisible to the customer);
  // type grouping is inherent to the chosen grouping mode and always renders when selected.
  const groups: LineGroup[] = [];
  if (estimate.groupingMode === "Scope" && estimate.showScopesOfWork) {
    const orderedScopes = [...estimate.scopes].sort((a, b) => a.sortOrder - b.sortOrder);
    for (const scope of orderedScopes) {
      const indexes = estimate.lines
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => line.estimateScopeOfWorkId === scope.estimateScopeOfWorkId)
        .map(({ index }) => index);
      if (indexes.length > 0) groups.push({ title: scope.scopeName, indexes });
    }
    const ungroupedIndexes = estimate.lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.estimateScopeOfWorkId === null)
      .map(({ index }) => index);
    if (ungroupedIndexes.length > 0) groups.push({ title: "Ungrouped", indexes: ungroupedIndexes });
  } else if (estimate.groupingMode === "Type") {
    (["Material", "Labor", "Equipment"] as const).forEach((lineType) => {
      const indexes = estimate.lines
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => line.lineType === lineType)
        .map(({ index }) => index);
      if (indexes.length > 0) groups.push({ title: LINE_TYPE_LABELS[lineType], indexes });
    });
  } else {
    groups.push({ title: null, indexes: estimate.lines.map((_, index) => index) });
  }

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 54 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.fontSize(20).text(estimate.estimateName, { continued: false });
    if (estimate.customerName) {
      doc.fontSize(11).fillColor("#555555").text(`Prepared for ${estimate.customerName}`);
      if (estimate.customerAddress) doc.fontSize(10).text(estimate.customerAddress);
    }
    doc.fillColor("#000000").fontSize(10).text(`Date: ${new Date(estimate.createdAt).toLocaleDateString()}`);
    if (estimate.engagementType === "Service") {
      const plan = resolveRecurrencePlan(estimate.expectedStartDate, estimate.expectedEndDate, estimate.recurrenceFrequency, estimate.recurrencePlan);
      doc.text(`Service schedule: ${describeRecurrence(plan.segments[0].rule)}`);
      doc.text(`Service term: ${estimate.expectedStartDate} through ${estimate.expectedEndDate} (inclusive)`);
      doc.text("Prices are per service visit. Planned dates are not invoice or payment dates.");
    }
    doc.moveDown(1.2);

    if (showLineItems) {
      const colX = { description: 54, qty: 300, unit: 350, total: 420 };

      const renderColumnHeader = () => {
        doc.fontSize(10).font("Helvetica-Bold");
        doc.text("Description", colX.description, doc.y, { continued: false });
        if (estimate.showQuantities) {
          doc.text("Qty", colX.qty, doc.y - 12);
          doc.text("Unit", colX.unit, doc.y - 12);
        }
        if (estimate.showLineTotals) {
          doc.text("Amount", colX.total, doc.y - 12);
        }
        doc.moveDown(0.3);
        doc.moveTo(54, doc.y).lineTo(558, doc.y).strokeColor("#cccccc").stroke();
        doc.font("Helvetica");
      };

      renderColumnHeader();

      groups.forEach((group) => {
        if (group.title !== null) {
          doc.moveDown(0.3);
          doc.fontSize(11).font("Helvetica-Bold").fillColor("#000000").text(group.title, colX.description, doc.y);
          doc.font("Helvetica");
          doc.moveDown(0.1);
        }

        let groupTotal = 0;
        group.indexes.forEach((index) => {
          const line = estimate.lines[index];
          const rowY = doc.y + 6;
          doc.fontSize(10).text(line.description, colX.description, rowY, { width: 230 });
          if (estimate.showQuantities) {
            doc.text(String(line.quantity), colX.qty, rowY);
            doc.text(line.unitName ?? "", colX.unit, rowY);
          }
          const sellAmount = pricing.lines[index]?.sellAmount ?? 0;
          groupTotal += sellAmount;
          if (estimate.showLineTotals) {
            doc.text(money(sellAmount), colX.total, rowY);
          }
          doc.moveDown(0.4);
        });

        if (group.title !== null && estimate.showLineTotals) {
          doc.fontSize(10).font("Helvetica-Bold").text(`Subtotal: ${money(groupTotal)}`, colX.description, doc.y, {
            width: 504,
            align: "right",
          });
          doc.font("Helvetica");
          doc.moveDown(0.3);
        }
      });

      doc.moveDown(0.6);
      doc.moveTo(54, doc.y).lineTo(558, doc.y).strokeColor("#cccccc").stroke();
      doc.moveDown(0.4);
    }

    if (estimate.showSummaryTotal) {
      doc.moveDown(showLineItems ? 0.2 : 2);
      doc.fontSize(14).font("Helvetica-Bold").text(`${estimate.engagementType === "Service" ? "Per service visit" : "Total"}: ${money(pricing.quotedTotal)}`, { align: "right" });
      if (estimate.engagementType === "Service") {
        const forecast = recurrenceForecast(resolveRecurrencePlan(estimate.expectedStartDate, estimate.expectedEndDate, estimate.recurrenceFrequency, estimate.recurrencePlan), pricing.quotedTotal);
        doc.fontSize(10).font("Helvetica").text(`${forecast.count} planned visits / projected service revenue: ${money(forecast.total)}`, { align: "right" });
      }
      doc.font("Helvetica");
    }

    if(estimate.showAlternates&&alternates.length) {
      if(doc.y>620)doc.addPage();
      doc.moveDown().fontSize(13).font("Helvetica-Bold").text("Alternates (not included in base bid)",54,doc.y,{width:504});
      for(const alternate of alternates) {
        if(doc.y>640)doc.addPage();
        doc.moveDown(0.5).fontSize(11).font("Helvetica-Bold").text(`${alternate.code}: ${alternate.title}`,54,doc.y,{width:504});
        doc.font("Helvetica").fontSize(10).text(`${alternate.status} / Separate alternate total: ${money(alternate.value)}`);
        let previousScope: string | null = null;
        for(const line of alternate.lines) {
          if(doc.y>660)doc.addPage();
          if(estimate.showScopesOfWork&&line.scopeName&&line.scopeName!==previousScope) {
            doc.moveDown(0.3).font("Helvetica-Bold").text(line.scopeName,54,doc.y,{width:504});
            previousScope=line.scopeName;
          }
          const quantity=estimate.showQuantities?` / ${line.quantity} ${line.unitName??""}`:"";
          const amount=estimate.showLineTotals?` / ${money(line.operation==="Deduct"?-line.sellAmount:line.sellAmount)}`:"";
          doc.font("Helvetica").text(`${line.operation}: ${line.description}${quantity}${amount}`,54,doc.y,{width:504});
        }
        renderCustomerNotes(doc,alternate.notes);
      }
    }
    renderCustomerNotes(doc, estimate.customerNotes);

    doc.end();
  });
}
