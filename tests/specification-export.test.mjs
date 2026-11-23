import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ExcelJS from "exceljs";
import { loadTs } from "./load-ts.mjs";

const exportUrl = new URL("../app/specification-export.ts", import.meta.url);
const source = (await readFile(exportUrl, "utf8")).replace('import("exceljs")', `import(${JSON.stringify(import.meta.resolve("exceljs"))})`);
const { specificationExportRows, specificationCsv, specificationExportBlob } = await loadTs(exportUrl, { [exportUrl.href]: source });
const groups = [
  { title: "Насосы", sections: [{ id: "pump" }] },
  { title: "Сборочный комплект гидравлики", sections: [{ id: "suction", title: "Всасывающая линия" }, { id: "discharge", title: "Напорная линия" }] },
];
const item = patch => ({ position: "01", name: "Насос", section: "pump", details: "22 кВт", quantity: 3, unit: "шт.", price: 123.45, status: "selected", ...patch });
const sample = () => [
  item({ position: "04.02", name: "Коллектор", section: "discharge", quantity: 1, price: null, details: "DN100 · PN16", status: "clarify", description: "Цена не указана" }),
  item({ position: "03.01", name: "Затвор", section: "suction", quantity: 2, price: 10.25, details: "DN50 · PN16" }),
  item({}),
];

test("exports displayed section order, current prices, units and warnings without changing items", () => {
  const items = sample(), saved = structuredClone(items);
  const rows = specificationExportRows(items, groups);
  assert.deepEqual(rows.filter(row => row.kind === "item").map(row => row.cells[0]), ["01.001", "04.001", "04.002"]);
  const pump = rows.find(row => row.kind === "item" && row.cells[0] === "01.001");
  assert.deepEqual(pump.cells, ["01.001", "Насос", 3, "шт.", 123.45, 370.35, "22 кВт", ""]);
  const missing = rows.find(row => row.kind === "item" && row.cells[0] === "04.002");
  assert.deepEqual(missing.cells.slice(4, 7), [null, null, "DN100 · PN16"]);
  assert.match(missing.cells[7], /Цена не указана/);
  assert.equal(rows.find(row => row.kind === "group" && row.cells[1] === "Сборочный комплект гидравлики").cells[5], 20.5);
  assert.deepEqual(rows.at(-1).cells, [null, "Итоговая стоимость", null, null, null, 390.85, null, "По заполненным ценам"]);
  assert.deepEqual(items, saved);
});

test("zero prices and decimal quantities remain numeric; an empty specification has a zero total", () => {
  const rows = specificationExportRows([item({ quantity: 1.5, price: 0, unit: "м" })], groups);
  assert.deepEqual(rows.find(row => row.kind === "item").cells.slice(2, 6), [1.5, "м", 0, 0]);
  assert.equal(rows.at(-1).cells[7], "");
  assert.equal(specificationExportRows([], groups).at(-1).cells[5], 0);
});

test("CSV keeps Cyrillic, quotes, separators and line breaks, and neutralizes formula-like text", async () => {
  const rows = specificationExportRows([item({ name: 'Насос; "А"\nвторая строка', details: '=HYPERLINK("bad")', quantity: 1.5 })], groups);
  const blob = await specificationExportBlob(rows, "csv");
  assert.equal(blob.type, "text/csv;charset=utf-8");
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer()).slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = specificationCsv(rows);
  assert.ok(csv.startsWith('\uFEFF"№";"Наименование";'));
  assert.ok(csv.includes('"Насос; ""А""\nвторая строка";1,5;"шт.";123,45;185,175;'));
  assert.ok(csv.includes('"\'=HYPERLINK(""bad"")"'));
  assert.ok(csv.endsWith("\r\n"));
  for (const text of ["+SUM(1)", "-1+1", "@SUM(1)", " \t=1+1"]) {
    assert.ok(specificationCsv([{ kind: "item", cells: [text] }]).includes(`"'${text}"`));
  }
});

test("XLSX is a readable workbook with text position identifiers, numbers, totals and warning notes", async () => {
  const rows = specificationExportRows(sample(), groups);
  const blob = await specificationExportBlob(rows, "xlsx");
  assert.equal(blob.type, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await blob.arrayBuffer());
  assert.equal(workbook.worksheets.length, 1);
  const sheet = workbook.getWorksheet("Спецификация");
  assert.equal(sheet.rowCount, rows.length);
  assert.equal(sheet.views[0].ySplit, 1);
  assert.equal(sheet.getRow(1).getCell(1).value, "№");
  assert.equal(sheet.getRow(1).getCell(1).font.bold, true);
  for (let index = 0; index < rows.length; index++) {
    rows[index].cells.forEach((value, column) => {
      const cell = sheet.getRow(index + 1).getCell(column + 1);
      if (column === 5 && rows[index].xlsx) {
        assert.equal(cell.type, ExcelJS.ValueType.Formula);
        assert.equal(cell.formula, rows[index].xlsx.sumFormula);
        assert.equal(cell.result ?? "", value ?? "");
      } else assert.equal(cell.value ?? null, value);
    });
  }
  const pumpIndex = rows.findIndex(row => row.kind === "item" && row.cells[0] === "01.001") + 1;
  assert.equal(sheet.getRow(pumpIndex).getCell(1).type, ExcelJS.ValueType.String);
  assert.equal(sheet.getRow(pumpIndex).getCell(3).type, ExcelJS.ValueType.Number);
  assert.equal(sheet.getRow(pumpIndex).getCell(5).numFmt, "#,##0.00");
  const missingIndex = rows.findIndex(row => row.kind === "item" && row.cells[0] === "04.002") + 1;
  assert.equal(sheet.getRow(missingIndex).getCell(5).value, null);
  assert.equal(sheet.getRow(missingIndex).getCell(6).result ?? "", "");
  assert.equal(sheet.getRow(missingIndex).getCell(6).formula, `IF(AND(ISNUMBER(C${missingIndex}),ISNUMBER(E${missingIndex})),C${missingIndex}*E${missingIndex},"")`);
  assert.match(sheet.getRow(missingIndex).getCell(8).value, /Цена не указана/);
});


test("XLSX formulas follow actual row addresses after status rows and sum each position once", async () => {
  const readiness={ready:false,costComplete:false,compositionComplete:false,technicalReady:true,findings:[{category:"composition",message:"Проверить состав"},{category:"price",message:"Указать цену"}]};
  const rows=specificationExportRows(sample(),groups,readiness),workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(await(await specificationExportBlob(rows,"xlsx")).arrayBuffer());
  const sheet=workbook.worksheets[0],indices=kind=>rows.flatMap((r,i)=>r.kind===kind?[i+1]:[]);
  assert.equal(sheet.getCell(`F${indices('item')[0]}`).formula,`IF(AND(ISNUMBER(C${indices('item')[0]}),ISNUMBER(E${indices('item')[0]})),C${indices('item')[0]}*E${indices('item')[0]},"")`);
  const [pumpGroup,hydraulics]=indices('group'),[suction,discharge]=indices('subgroup'),[pump,valve,collector]=indices('item');
  assert.equal(sheet.getCell(`F${pumpGroup}`).formula,`SUM(F${pump})`);
  assert.equal(sheet.getCell(`F${hydraulics}`).formula,`SUM(F${valve},F${collector})`);
  assert.equal(sheet.getCell(`F${suction}`).formula,`SUM(F${valve})`);assert.equal(sheet.getCell(`F${discharge}`).formula,`SUM(F${collector})`);
  assert.equal(sheet.getCell(`F${rows.length}`).formula,`SUM(F${pumpGroup},F${hydraulics})`);
  assert.equal(sheet.getCell(`F${rows.length}`).result,390.85);
});

test("XLSX preserves known frame cost, zero and fractional inputs, and leaves other ledgers untouched", async () => {
  const rows=specificationExportRows([item({quantity:1.5,price:20}),item({name:'Нулевая цена',price:0}),item({name:'Нулевое количество',quantity:0}),item({name:'Рама',section:'frame',quantity:2,price:null,technicalStatus:'incomplete',frameAssembly:{parts:[{name:'Сталь',quantity:2,unit:'м',unitPriceRub:100,source:'Каталог'},{name:'Сварка',quantity:1,unit:'компл.',unitPriceRub:null,source:'Нет цены'}]}})],[...groups,{title:'Рама',sections:[{id:'frame'}]}]);
  const original=structuredClone(rows),wb=new ExcelJS.Workbook();await wb.xlsx.load(await(await specificationExportBlob(rows,'xlsx')).arrayBuffer());assert.deepEqual(rows,original);
  const sheet=wb.worksheets[0],cell=name=>sheet.getRow(rows.findIndex(r=>r.kind==='item'&&r.cells[1]===name)+1);
  assert.equal(cell('Насос').getCell(6).result,30);assert.equal(cell('Нулевая цена').getCell(6).result,0);assert.equal(cell('Нулевое количество').getCell(6).result,0);
  assert.equal(cell('Рама').getCell(5).value,200);assert.equal(cell('Рама').getCell(6).result,400);assert.match(cell('Рама').getCell(8).value,/только известная часть/);
  assert.equal(rows.find(r=>r.cells[1]==='Рама'&&r.kind==='item').cells[4],null,'CSV retains its existing accounting');
  const separate=[{kind:'item',cells:['1','Масса',2,'шт.',5,10,'','']},{kind:'total',cells:[null,'Эксплуатационная масса',null,null,null,50,null,null]}];
  const other=new ExcelJS.Workbook();await other.xlsx.load(await(await specificationExportBlob(separate,'xlsx')).arrayBuffer());assert.equal(other.worksheets[0].getCell('F2').value,50);
});
