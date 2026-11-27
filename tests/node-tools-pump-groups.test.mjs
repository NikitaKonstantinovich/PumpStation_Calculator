import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTs } from "./load-ts.mjs";

const { executePumpOperation, validatePumpSelection } = await loadTs(new URL("../app/node-tools/pump-runtime.ts", import.meta.url));
const { groupPumpResults } = await loadTs(new URL("../app/node-tools/pump-result-groups.ts", import.meta.url));
const tableModule = new URL("../app/node-tools/pump-candidate-table.tsx", import.meta.url);
const { CandidateTable } = await loadTs(tableModule, { [tableModule.href]: (await readFile(tableModule, "utf8")).replace('from "react"', `from ${JSON.stringify(import.meta.resolve("react"))}`) });
const item = (id, efficiencyClass, extra = {}) => ({
  variantId: id, modelId: "cdm10-2", curveSetId: "qh-cdm10-2", frequencyHz: 50, issues: [], provenance: {},
  pump: { id, manufacturer: "CNP", series: "CDM", model: "CDM10-2", execution: "CDM10-2FSWPC", type: "vertical_multistage",
    power: 3, frequencyHz: 50, speedRpm: 2900, medium: "water", active: true, selectable: true,
    curve: [[0, 30], [10, 20], [20, 10]], article: id, electric: { efficiencyClass, currentA: efficiencyClass === "IE2" ? 7 : 6 },
    price: 1000, priceKind: "net", priceCurrency: "RUB", ...extra }
});
function fixture(items = [
  item("ie2", "IE2"), item("ie3", "IE3", {price: 1100}), item("ie4", "IE4", {price: 1200}),
  {...item("next", "IE3", {model: "CDM10-3", execution: "CDM10-3FSWPC", price: 2000}), modelId: "cdm10-3"},
]) {
  const snapshot = { sourceId: "pump_catalog_v2", id: "a".repeat(64), status: "ready", issues: [], items };
  const context = {values: {}, defaults: {}, role: "admin", resources: {pump_catalog_v2: snapshot}};
  const run = (operation, inputs) => executePumpOperation({id: operation, operation}, inputs, context);
  const catalog = run("pump.catalog", {source: "pump_catalog_v2"}).value;
  const filtered = run("pump.filter", {catalog, request: {flowRate: 10, head: 20, staticHead: 0, workingPumpCount: 1, medium: "water"}}).value;
  const reserved = run("pump.reserve", {candidates: filtered, minimum: -5}).value;
  const measured = run("pump.measure", {candidates: reserved, pricing: {usdRate: 85, cnyRate: 13}}).value;
  const binding = value => ({key: "selectedPump", node: "selected", field: {kind: "object", meaning: "pumpSelectionProof"}, value, editable: true, active: true});
  const ranked = run("pump.rank", {candidates: measured, mode: "price", limit: 2}).value;
  const proof = id => ({variantId: id, snapshotId: ranked.snapshotId, requestKey: ranked.requestKey});
  const table = id => run("pump.table", {candidates: ranked, binding: binding(id ? proof(id) : null), preset: "price"}).value;
  return {run, snapshot, measured, ranked, binding, proof, table};
}

test("high-temperature CHLF(T) is hidden before the result limit and a saved execution keeps its price", () => {
  const family = { series: "CHLF(T)", model: "CHLF(T)20-20", type: "horizontal_multistage" };
  const standard = "CHLFT20-20LSWPC", hot = "CHLFT20-20LSWPR";
  const f = fixture([
    item(standard, "IE3", { ...family, execution: standard, price: 42300.96 }),
    item(hot, "IE3", { ...family, execution: hot, price: 44439.77 }),
    item("other", "IE3", { price: 50000, fluid: { temperatureMaxC: 105 } }),
  ]);
  const saved = { variantId: hot, snapshotId: f.measured.snapshotId, requestKey: f.measured.requestKey };
  assert.deepEqual(f.ranked.rows.map(row => row.variantId), [standard, "other"]);
  assert.equal(f.ranked.total, 2);
  for (const data of [f.measured, f.ranked]) {
    const table = f.run("pump.table", { candidates: data, binding: f.binding(saved) }).value;
    assert.deepEqual(table.rows.map(row => row.variantId), [standard, "other"]);
    assert.equal(table.total, 2);
    assert.equal(table.selection.valid, true);
    const selected = f.run("pump.select", { candidates: data, binding: f.binding(saved) });
    assert.equal(selected.value.pump.article, hot);
    assert.equal(selected.selection.purchasePriceRub, 44439.77);
    assert.equal(validatePumpSelection(data, { ...saved, requestKey: "changed" }).valid, false);
  }
  const one = f.run("pump.rank", { candidates: f.measured, mode: "price", limit: 1 }).value;
  assert.equal(validatePumpSelection(one, saved).valid, false);
  const onlyHot = fixture([item(hot, "IE3", { ...family, execution: hot })]);
  assert.deepEqual(onlyHot.table().rows, []);
  assert.equal(onlyHot.table().total, 0);
  assert.match(onlyHot.table().hint, /не найдено/);
});

test("same designation uses one result slot while every IE2/IE3/IE4 article stays selectable", () => {
  const f = fixture(), before = JSON.stringify(f.snapshot);
  assert.equal(f.ranked.total, 4);
  assert.equal(f.ranked.totalGroups, 2);
  assert.deepEqual(f.ranked.rows.map(row => row.variantId), ["ie2", "ie3", "ie4", "next"]);
  const one = f.run("pump.rank", {candidates: f.measured, mode: "price", limit: 1}).value;
  assert.deepEqual(one.rows.map(row => row.variantId), ["ie2", "ie3", "ie4"]);
  assert.equal(one.totalGroups, 2);
  for (const id of ["ie2", "ie3", "ie4"]) {
    assert.equal(validatePumpSelection(one, f.proof(id)).valid, true, id);
    const selected = f.run("pump.select", {candidates: one, binding: f.binding(f.proof(id))});
    assert.equal(selected.value.variantId, id);
    assert.equal(selected.value.pump.article, id);
  }
  assert.equal(JSON.stringify(f.snapshot), before);
});

test("saved alternative remains visible with its own price, proof and engine label", () => {
  const f = fixture(), table = f.table("ie3"), first = table.rows[0];
  assert.equal(table.rows.length, 2);
  assert.equal(table.total, 2);
  assert.equal(first.variantId, "ie3");
  assert.equal(first.purchasePriceRub, 1100);
  assert.match(first.variantLabel, /IE3.*6 А.*арт. ie3/);
  assert.equal(first.variantOptions.length, 3);
  assert(first.variantOptions.every(row => !row.item && !row.candidate && !row.variantOptions));
  assert.equal(table.selection.valid, true);
  assert.equal(f.table().selection.valid, false);
  const stale = f.run("pump.table", {candidates: f.ranked, binding: f.binding({...f.proof("ie3"), requestKey: "old"})}).value;
  assert.equal(stale.rows[0].variantId, "ie3");
  assert.equal(stale.selection.stale, true);
});

test("grouping keeps distinct manufacturers, hydraulic models, connections, frequencies and motor powers separate", () => {
  const {measured} = fixture(), base = measured.rows[0];
  const rows = [base, ...[
    {manufacturer: "Another"}, {series: "CDMF"}, {execution: "CDM10-2YSWPC"}, {power: 4},
    {speedRpm: 3500}, {type: "inline"}, {medium: "wastewater"},
  ].map((patch, i) => ({...base, variantId: String(i), item: {...base.item, pump: {...base.item.pump, ...patch}}})),
    {...base, variantId: "frequency", frequencyHz: 60}, {...base, variantId: "model", modelId: "another-model"},
    {...base, variantId: "curve", curveSetId: "different-curve"}];
  assert.equal(groupPumpResults(rows).length, rows.length);
  const spacing = {...base, variantId: "spaces", item: {...base.item, pump: {...base.item.pump, execution: " cdm 10-2 FSWPC "}}};
  assert.equal(groupPumpResults([base, spacing]).length, 1);
  assert.equal(groupPumpResults([{...base, modelId: ""}, {...spacing, modelId: ""}]).length, 2);
});

test("result table renders a single radio per designation and exposes every motor/article", () => {
  const f = fixture(), view = f.table("ie3");
  const render = props => renderToStaticMarkup(createElement(CandidateTable, {view, disabled: false, showOrigin: false, change() {}, ...props}));
  const html = render();
  assert.equal((html.match(/type="radio"/g) ?? []).length, 2);
  assert.equal((html.match(/<select/g) ?? []).length, 1);
  assert.equal((html.match(/<option/g) ?? []).length, 3);
  assert.match(html, /Показано 2 из 2/);
  assert.match(html, /<option value="ie3" selected="">/);
  for (const id of ["ie2", "ie3", "ie4"]) assert(html.includes(`арт. ${id}`));
  assert.match(render({disabled: true}), /<select[^>]+disabled=""/);
  assert.match(render({view: {...view, binding: {...view.binding, editable: false}}}), /<select[^>]+disabled=""/);
});

test("invalid variants remain diagnostic and cannot be selected from the grouped table", () => {
  const f = fixture(), data = structuredClone(f.ranked);
  data.rows[1].selectable = false;
  data.rows[1].candidate.point = null;
  data.rows[1].pointIssue = "Нет рабочей точки";
  const view = f.run("pump.table", {candidates: data, binding: f.binding(f.proof("ie3"))}).value;
  assert.equal(view.selection.valid, false);
  const html = renderToStaticMarkup(createElement(CandidateTable, {view, disabled: false, showOrigin: false, change() {}}));
  assert.match(html, /<option value="ie3" disabled="" selected="">/);
  assert.match(html, /Нет рабочей точки/);
});
