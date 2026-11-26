import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

const load = name => loadTs(new URL("../app/" + name + ".ts", import.meta.url));
const { catalogPressures } = await load("flange-dimensions");
const { jointFlangeThickness: joint } = await load("joint-flange-dimensions");
const { derivedFlangeRows, verificationFlangeIndex: index, verificationFlangeJoints: joints, verificationFlangeRows: pin } = await load("flange-verification");
const { withEvaluationProgram, withCircuit } = await load("engineering/runtime");
const workbook = JSON.parse(await readFile(new URL("../public/binding-components.json", import.meta.url), "utf8"));
function freezeJson(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freezeJson);
  }
  return value;
}
freezeJson(workbook);
const checked = () => ({ ...workbook, items: pin(workbook.items, new WeakMap()) });
const loose = "фланцы-006-r0118", weld = "grossner-en01:35557", collar = "воротники-002-r0037";
const donor = (id, tableId, sourceRow, fields = {}, catalogId = "фланцы") => ({
  id, tableId, sourceRow, catalogId, family: "Фланец плоский Сталь 20", prices: [],
  fields: Object.entries(fields).map(([label, value]) => ({ column: label, headerPath: [label], value })),
});

test("the pressure index uses all PN donors in table/source order and keeps candidate order", () => {
  const rows = freezeJson([
    donor("b", "one", 3, { DN: 50 }), donor("first", "two", 1, { DN: 50 }),
    donor("donor", "one", 1, { Давление: "PN16" }, "прочие"), donor("a", "one", 2, { DN: 50 }),
    donor("next", "one", 4, { PN: "PN25" }), donor("c", "one", 4, { DN: 50 }),
    donor("own", undefined, undefined, { DN: 50, PN: "2,5" }),
  ]);
  const scoped = pin(rows, new WeakMap());
  assert.deepEqual(index(scoped).pressures, catalogPressures(rows));
  assert.deepEqual([...index(scoped).pressures], [["donor", 16], ["a", 16], ["b", 16], ["next", 25], ["c", 25], ["own", 2.5]]);
  assert.deepEqual(index(scoped).byDn.get(50).map(row => row.id), ["b", "first", "a", "c", "own"]);
  assert.strictEqual(index(scoped), index(scoped));
  assert.equal(index(rows), undefined);
});

test("all physical arguments distinguish cached joints, including negative and stamped executions", () => {
  const db = checked();
  const cases = [
    ["aisi304", 100, 16], ["aisi304", 100, 10], ["st20", 100, 16], ["aisi304", 65, 16],
    ["aisi304", 100, 16, collar, undefined, loose], ["aisi304", 100, 16, collar, undefined, loose, true],
    ["aisi304", 100, 16, "missing-collar", undefined, loose], ["aisi304", 100, 16, collar, undefined, "missing-loose"],
    ["aisi304", 100, 16, undefined, weld], ["aisi304", 100, 10, undefined, weld],
    ["aisi304", 100, 16, undefined, "missing-weld"], ["st20", 99999, 16],
  ];
  for (const [i, args] of cases.entries()) {
    const expected = joint(workbook, ...args), first = joint(db, ...args);
    assert.deepEqual(first, expected);
    assert.deepEqual(joint(db, ...args), expected);
    assert.equal(joints(db.items).size, i + 1);
  }
  const approved = joint(db, "aisi304", 100, 16, collar, undefined, loose);
  assert.equal(approved.holes, 8);
  assert.deepEqual([...approved.partThicknesses.values()], [3, 22]);
  assert.ok(approved.source && approved.dimensions.every(d => d.source));
  assert.ok(joint(db, "st20", 99999, 16).warnings.length);
  const original = joint(db, "aisi304", 100, 16);
  for (const result of [original, joint(db, "aisi304", 100, 16)]) {
    result.dimensions[0].source = "edited";
    result.warnings.push("edited");
    result.partThicknesses.clear();
  }
  assert.deepEqual(joint(db, "aisi304", 100, 16), joint(workbook, "aisi304", 100, 16));
  const otherSource = { ...db, source: { ...db.source, sha256: "replacement" } };
  const args = ["aisi304", 100, 10, undefined, weld];
  assert.deepEqual(joint(otherSource, ...args), joint({ ...workbook, source: otherSource.source }, ...args));
  assert.notDeepEqual(joint(otherSource, ...args), joint(db, ...args));
});

test("separate verifications, changed imports and mutable cells cannot share results", () => {
  const cell = donor("f", "source", 1, { DN: 50, PN: 16, "Толщина фланца, мм": 12, "Источник размеров фланца": "A" });
  const imported = { items: [cell] };
  const request = new WeakMap();
  assert.strictEqual(pin(imported.items, request), imported.items);
  Object.freeze(imported.items); // an importer may still edit a nested cell
  assert.strictEqual(pin(imported.items, request), imported.items);
  const publish = () => freezeJson(structuredClone(imported.items));
  const first = publish(), a = { items: pin(first, request) }, b = { items: pin(first, new WeakMap()) };
  assert.strictEqual(pin(first, request), a.items);
  assert.notStrictEqual(index(a.items), index(b.items));
  assert.notStrictEqual(joints(a.items), joints(b.items));
  const args = ["st20", 50, 16, undefined, "f"];
  assert.equal(joint(imported, ...args).thicknessMm, 24);
  assert.equal(joint(a, ...args).thicknessMm, 24);
  cell.fields.find(f => f.column === "Толщина фланца, мм").value = 15;
  cell.fields.find(f => f.column === "PN").value = 25;
  assert.equal(joint(imported, ...args).found, false);
  assert.equal(joint(imported, "st20", 50, 25, undefined, "f").thicknessMm, 30);
  const changed = { items: pin(publish(), request) };
  assert.equal(joint(changed, ...args).found, false);
  assert.equal(joint(changed, "st20", 50, 25, undefined, "f").thicknessMm, 30);
  assert.equal(joint(a, ...args).thicknessMm, 24);
});

test("price overlays reuse the parent view; normalized geometry retains its own PN and row provenance", () => {
  const original = freezeJson([
    donor("t-r1", undefined, undefined, { PN: 16 }, "прочие"),
    donor("t-r2", undefined, undefined, { DN: 50, "Толщина фланца, мм": 12, "Источник размеров фланца": "A" }),
  ]);
  const parent = pin(original, new WeakMap());
  const prices = derivedFlangeRows(parent, parent.map(item => ({ ...item, prices: [] })), "prices");
  const normalized = rows => derivedFlangeRows(rows, rows.map((item, i) => ({ ...item, sourceRow: i + 1, tableId: "t" })), "geometry");
  const geo = normalized(prices), other = normalized(parent);
  assert.strictEqual(index(parent), index(prices));
  assert.notStrictEqual(index(parent), index(geo));
  assert.strictEqual(index(geo), index(other));
  assert.strictEqual(joints(geo), joints(other));
  const args = ["st20", 50, 16, undefined, "t-r2"];
  assert.equal(joint({ items: parent }, ...args).found, false);
  assert.deepEqual(joint({ items: geo }, ...args), joint({ items: structuredClone(geo) }, ...args));
  assert.equal(joint({ items: other }, ...args).thicknessMm, 24);
});

test("an engineering rule selecting a different flange assembly on circuit 2 gets its own joint", () => {
  const db = checked(), args = ["aisi304", 100, 16];
  const alternate = { version: "circuit-rule", args: { "flangeKinds@second": [] }, plans: {
    "flangeKinds@second": { steps: [{ id: "result", fields: [{ key: "value" }], values: { value: ["weldFlange"] }, links: [], expressions: {} }] },
  } };
  withEvaluationProgram(alternate, () => {
    const first = joint(db, ...args);
    const second = withCircuit(true, () => joint(db, ...args));
    assert.notDeepEqual(first, second);
    assert.deepEqual(second, withCircuit(true, () => joint(workbook, ...args)));
    assert.deepEqual(first, joint(db, ...args));
    assert.equal(joints(db.items).size, 2);
  });
});
