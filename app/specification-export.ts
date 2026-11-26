import { numberSpecificationItems } from "./specification-order";
import { installedInsertionBom } from "./calculated-insertion";
import { hydraulicAssemblyDescription } from "./hydraulic-option-assembly";
import type { SpecItem, SpecSection } from "./project-config";
import { specificationItemPresentation, specificationSection } from "./specification-presentation";
import { specificationHasPrice as hasPrice, specificationLineTotal, type SpecificationReadiness } from "./specification-readiness";

export type SpecificationExportFormat = "csv" | "xlsx";
type SpecificationGroup = { number?: number; title: string; sections: { id: SpecSection; title?: string }[] };
type ExportCell = string | number | null;
export type SpecificationExportRow = {
  kind: "header" | "group" | "subgroup" | "item" | "total" | "status";
  cells: ExportCell[];
  /** Explicit XLSX calculation; other exports (including masses) keep their own accounting. */
  xlsx?: { sumFormula: string; unitPrice?: number; note?: string };
};

// Compress adjacent leaf rows into ranges; never sum both details and subtotals.
const sumFormula = (numbers: number[]): string => {
  const ranges: string[] = [];
  for (let i = 0; i < numbers.length; i++) {
    const first = numbers[i]; let last = first;
    while (numbers[i + 1] === last + 1) last = numbers[++i];
    ranges.push(first === last ? `F${first}` : `F${first}:F${last}`);
  }
  return ranges.length ? `SUM(${ranges.join(",")})` : "0";
};
const subtotal = (items: SpecItem[]) => items.reduce((sum, item) => sum + specificationLineTotal(item), 0);
const partialTotalNote = (items: SpecItem[]) => items.some(item => !hasPrice(item)) ? "По заполненным ценам" : "";

// The caller supplies the displayed rows, including current pump prices and tank volume.
export function specificationExportRows(items: SpecItem[], groups: SpecificationGroup[], readiness?: SpecificationReadiness, present=specificationItemPresentation): SpecificationExportRow[] {
  items = numberSpecificationItems(items);
  const rows: SpecificationExportRow[] = [{ kind: "header", cells: ["№", "Наименование", "Кол-во", "Ед.", "Цена, ₽", "Сумма, ₽", "Описание", "Примечание"] }];
  if (readiness) {
    rows.push({ kind: "status", cells: [null, readiness.ready ? "Спецификация готова" : "Черновик — спецификация не завершена", null, null, null, null,
      `Состав: ${readiness.compositionComplete ? "полный" : "не завершён"}; техническая проверка: ${readiness.technicalReady ? "пройдена" : "не завершена"}; стоимость: ${readiness.costComplete ? "полная" : "неполная"}`, null] });
    for (const finding of readiness.findings) rows.push({ kind: "status", cells: [null, ({ composition: "Состав", technical: "Техническая проверка", price: "Стоимость" })[finding.category], null, null, null, null, null, finding.message] });
  }
  const sectionRow = (title: string, members: SpecItem[], kind: "group" | "subgroup"): SpecificationExportRow => ({
    kind, cells: [null, title, null, null, null, subtotal(members), `${members.length} поз.`, partialTotalNote(members)],
  });
  const groupNumbers: number[] = [];
  for (const group of groups) {
    const groupItems = items.filter(item => group.sections.some(section => section.id === specificationSection(item)));
    const heading=sectionRow(group.title, groupItems, "group");heading.cells[0]=group.number??null;rows.push(heading);
    groupNumbers.push(rows.length);
    const groupMembers: number[] = [];
    for (const section of group.sections) {
      const members = groupItems.filter(item => specificationSection(item) === section.id);
      const subheading = section.title ? sectionRow(section.title, members, "subgroup") : undefined;
      if (subheading) rows.push(subheading);
      const memberNumbers: number[] = [];
      for (const item of members) {
        const presentation = present(item), number = rows.length + 1;
        const total = (hasPrice(item)||item.frameAssembly) && item.quantity > 0 ? specificationLineTotal(item) : null;
        const framePrice = item.frameAssembly && item.technicalStatus !== "stale" && total !== null ? total / item.quantity : undefined;
        memberNumbers.push(number); groupMembers.push(number);
        rows.push({ kind: "item", cells: [item.position, item.name, item.quantity, item.unit ?? "шт.",
          hasPrice(item) ? item.price! : null, total,
          presentation.description + (item.elevationInsertion ? "\n" + [item.description, "Состав высотной вставки на 1 шт.", ...item.elevationInsertion.parts.map(p => `${p.name} — ${p.quantity ?? "?"} ${p.unit}, ${p.cost ?? "?"} ₽ · ${p.source}`)].filter(Boolean).join("\n") : "") + (item.frameAssembly ? `\nСостав рамы (учтён один раз):\n${item.frameAssembly.parts.map(p=>`${p.name}; ${p.quantity} ${p.unit}; цена ${p.unitPriceRub??"не определена"}; стоимость ${p.unitPriceRub===null?"не определена":p.quantity*p.unitPriceRub}; ${p.source}`).join("\n")}` : "") + (item.hydraulicAssembly ? `\n${hydraulicAssemblyDescription(item.hydraulicAssembly)}` : "") + (item.insertionAssembly ? `\nИсточник вставки: ${item.insertionAssembly.snapshot.id}; ревизия ${item.insertionAssembly.snapshot.revision}; версия каталога ${item.insertionAssembly.snapshot.catalogVersion}.\nВложенный состав на 1 изделие (включён в цену, не суммируется повторно):\n${installedInsertionBom(item.insertionAssembly, item.insertionRequirement?.checkPressure).map(part => `${part.role}: ${part.name}; ${part.quantity ?? "?"} ${part.unit}; стоимость ${part.cost ?? "не подтверждена"}; ${part.source ?? "нет источника"}`).join("\n")}` : ""), presentation.hasWarning ? presentation.warningText : ""], xlsx: {
            sumFormula: `IF(AND(ISNUMBER(C${number}),ISNUMBER(E${number})),C${number}*E${number},"")`,
            ...(framePrice !== undefined ? { unitPrice: framePrice } : {}),
            ...(framePrice !== undefined && !hasPrice(item) ? { note: "В цене и сумме рамы показана только известная часть стоимости; полный расчёт не завершён." } : {}),
          } });
      }
      if (subheading) subheading.xlsx = { sumFormula: sumFormula(memberNumbers) };
    }
    heading.xlsx = { sumFormula: sumFormula(groupMembers) };
  }
  rows.push({ kind: "total", xlsx: { sumFormula: sumFormula(groupNumbers) }, cells: [null, readiness && !readiness.costComplete ? "Известная часть стоимости" : "Итоговая стоимость", null, null, null, subtotal(items), null,
    readiness && !readiness.costComplete ? "Стоимость станции неполная; см. незавершённые узлы и цены." : partialTotalNote(items)] });
  return rows;
}

export function specificationCsv(rows: SpecificationExportRow[]): string {
  const cell = (value: ExportCell) => {
    if (value === null) return "";
    if (typeof value === "number") return String(value).replace(".", ",");
    // Quoting alone does not stop spreadsheet applications from executing formulas.
    const safe = /^[\s\uFEFF]*[=+@-]/u.test(value) ? `'${value}` : value;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return "\uFEFF" + rows.map(row => row.cells.map(cell).join(";")).join("\r\n") + "\r\n";
}

export async function specificationXlsx(rows: SpecificationExportRow[]): Promise<Blob> {
  // Load the XLSX writer only when this format is requested.
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Pump Station Calculator";
  workbook.calcProperties.fullCalcOnLoad = true;
  const sheet = workbook.addWorksheet("Спецификация", {
    views: [{ state: "frozen", ySplit: 1 }],
    pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  sheet.columns = [10, 48, 12, 10, 18, 20, 56, 64].map(width => ({ width }));
  sheet.getColumn(5).numFmt = '#,##0.00';
  sheet.getColumn(6).numFmt = '#,##0.00';
  sheet.pageSetup.printTitlesRow = "1:1";
  for (const source of rows) {
    const row = sheet.addRow(source.cells);
    if (source.xlsx) {
      if (source.xlsx.unitPrice !== undefined) row.getCell(5).value = source.xlsx.unitPrice;
      if (source.xlsx.note) row.getCell(8).value = [source.cells[7], source.xlsx.note].filter(Boolean).join(" ");
      const quantity = source.cells[2], price = source.xlsx.unitPrice ?? source.cells[4];
      const result = source.kind === "item"
        ? typeof quantity === "number" && typeof price === "number" ? quantity * price : ""
        : source.cells[5] ?? 0;
      row.getCell(6).value = { formula: source.xlsx.sumFormula, result };
    }
    row.eachCell({ includeEmpty: true }, (cell, column) => {
      cell.font = { name: "Calibri", size: 11 };
      cell.alignment = { vertical: "top", wrapText: true, horizontal: column >= 3 && column <= 6 ? "right" : "left" };
      cell.border = { bottom: { style: "hair", color: { argb: "FFDCE3E8" } } };
      if (source.kind !== "item") {
        const header = source.kind === "header";
        cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: header ? "FFFFFFFF" : "FF273B49" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: header ? "FF234A62" : source.kind === "subgroup" ? "FFF7F9FA" : "FFE7EFF5" } };
      }
    });
    if (source.kind === "header") row.height = 30;
    // Position identifiers must remain text, including leading zeroes and dots.
    if (source.kind === "item") row.getCell(1).numFmt = "@";
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([new Uint8Array(buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export async function specificationExportBlob(rows: SpecificationExportRow[], format: SpecificationExportFormat): Promise<Blob> {
  return format === "csv" ? new Blob([specificationCsv(rows)], { type: "text/csv;charset=utf-8" }) : specificationXlsx(rows);
}
