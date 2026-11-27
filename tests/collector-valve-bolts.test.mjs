import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

const { makeCollectorCatalog } = await loadTs(new URL("../app/collector-catalog.ts", import.meta.url));
const { calculateCollector, currentCollectorLengthRule } = await loadTs(new URL("../app/collector-calculations.ts", import.meta.url));
const { selectJointFasteners } = await loadTs(new URL("../app/line-spec-parts.ts", import.meta.url));
const { createProject } = await loadTs(new URL("../app/project-config.ts", import.meta.url));
const { synchronizeCollectors } = await loadTs(new URL("../app/collector-project.ts", import.meta.url));
const source = JSON.parse(await readFile(new URL("../public/binding-components.json", import.meta.url), "utf8"));
const reference = JSON.parse(await readFile(new URL("../app/suction-fasteners.json", import.meta.url), "utf8"));
function stationFastener(material, dn, pn, ringId) {
  const { wafer017WLength: thickness } = reference.find(row => row.dn === dn && row.pn === pn);
  return selectJointFasteners(source, material, dn, pn, { gaskets: 0, thickness, allowStudFallback: true }, undefined, undefined, ringId);
}
const config = (material = "st20", pn = 16, dn = 80) => ({ type:"discharge", dn:100, pn, material, connection:"flanged", eccentric:false, stationType:"utility", simultaneous:false, jockey:false,
  primary:{flow:60,working:2,reserve:1,dn,connection:"flanged",spacing:500,pn}, secondary:null });

test("collector references use the same full standard 017W fasteners as the station for every material, DN and PN", () => {
  const catalog = makeCollectorCatalog(source);
  assert.equal(catalog.valveBolts.length, 120);
  for (const ref of catalog.valveBolts) {
    const selected = stationFastener(ref.material, ref.dn, ref.pn);
    assert.equal(ref.length, selected.standardLength);
    assert.equal(ref.minimumLengthMm, selected.length);
    assert.equal(ref.componentId, selected.bolt?.id ?? null);
    assert.match(ref.source, /017W/);
  }
  for (const material of ["st20", "aisi304"]) for (const pn of [10,16,25]) for (const dn of [32,40,50,65,80,100]) {
    const c = config(material,pn,dn), r = calculateCollector(c,catalog);
    const ringId = r.bom.find(row => row.role === "branch1-looseFlange" && row.componentId?.startsWith("фланцы-004-"))?.componentId;
    const selected = stationFastener(material,dn,pn,ringId);
    const main = catalog.components.find(part => part.kind === "pipe" && part.material === material && part.dn === 100 && part.pn === pn);
    assert.equal(r.branchLengthsMm[0], selected.warnings.length ? null : main.outerDiameter/2 + 1.1*selected.standardLength);
  }
});

test("the DN250 PN25 stainless branch uses the actual 250 mm M27 stud length and leaves procurement to the station", () => {
  const catalog = makeCollectorCatalog(source), c = { ...config("aisi304", 25, 250), dn: 300 };
  const r = calculateCollector(c, catalog);
  const ref = r.branchBoltReferences[0];
  assert.equal(ref.fastener, "stud");
  assert.equal(ref.length, 250);
  assert.equal(ref.componentId, "метизы-007-r0215");
  assert.match(ref.source, /шпилька, гайка и шайба с каждого конца/);
  const pipe = catalog.components.find(part => part.kind === "pipe" && part.material === "aisi304" && part.dn === 300 && part.pn === 25);
  assert.equal(r.branchLengthsMm[0], pipe.outerDiameter / 2 + 1.1 * ref.length);
  assert.ok(r.bom.every(part => part.componentId !== ref.componentId));
});

test("both circuits use their own valve DN/PN; old flange bolts never size the branches", () => {
  const catalog = makeCollectorCatalog(source), c = config(); c.stationType="combined";
  c.secondary={...c.primary,dn:50,pn:10,working:1,reserve:0};
  for (const old of catalog.bolts) old.length=9999;
  const result=calculateCollector(c,catalog);
  assert.deepEqual(result.branchBoltReferences.map(ref=>[ref.dn,ref.pn,ref.length]),[[80,16,115],[50,10,100]]);
  assert.deepEqual(result.branchLengthsMm,[180.5,164]);
  assert.deepEqual(calculateCollector({...c,type:"suction"},catalog).branchLengthsMm,result.branchLengthsMm);
  assert.ok(result.bom.every(part=>!["bolt","nut","washer"].includes(part.kind)));
  const oldOnly={...catalog};delete oldOnly.valveBolts;
  assert.deepEqual(calculateCollector(c,oldOnly).branchLengthsMm,[null,null]);
});

test("DN25 threaded outlets use the rated blank, include reserve pumps and invalidate old threaded prices", async () => {
  const catalog = makeCollectorCatalog(source);
  const flanged = config(), c = {...flanged, dn:125, stationType:"fire", jockey:true,
    secondary:{...flanged.primary,dn:25,working:1,reserve:1,connection:"threaded"}};
  catalog.valveBolts = catalog.valveBolts.filter(b=>b.dn !== 25);
  for (const type of ["suction","discharge"]) {
    const result = calculateCollector({...c,type},catalog);
    assert.equal(result.complete,true,result.warnings.join("\n"));
    assert.equal(result.branchBoltReferences[1],null);
    assert.ok(result.branchBoltReferences[0].length > 0);
    const outlet = result.bom.find(r=>r.role==="branch2-pipe");
    assert.equal(outlet.componentId,"thread-end:dnru-d270-18512");
    assert.deepEqual([outlet.unit,outlet.quantity],["шт.",2]);
    assert.equal(result.bom.find(r=>r.role==="painting-branch2").quantity, 2 * .038);
    assert.equal(result.branchLengthsMm[1], Math.sqrt((133/2)**2 - (33.5/2)**2) + 38);
    for (const rule of ["017W-standard-fastener-v2","017W-standard-bolt-v1"]) {
      assert.equal(currentCollectorLengthRule({...result,branchLengthRule:rule},c),false);
      assert.equal(currentCollectorLengthRule({...result,branchLengthRule:rule},flanged),true);
    }
  }
  const insufficient = calculateCollector({...c,secondary:{...c.secondary,pn:25}},catalog);
  assert.equal(insufficient.price,null);
  assert.ok(insufficient.warnings.some(w=>w.includes("резьбовой патрубок") && w.includes("DN25")));
  assert.ok(insufficient.warnings.every(w=>!w.includes("017W")));
});

test("a short threaded end on an eccentric second circuit gets priced saddle pipe and one butt joint per pump", () => {
  const catalog = makeCollectorCatalog(source);
  for (const material of ["st20", "aisi304"]) {
    const c = {...config(material), type:"suction", eccentric:true, dn:125, stationType:"fire", jockey:true};
    c.secondary = {...c.primary, dn:25, working:1, reserve:1, connection:"threaded"};
    const result = calculateCollector(c, catalog);
    assert.equal(result.complete, true, result.warnings.join("\n"));
    const row = role => result.bom.find(part => part.role === role);
    const component = role => catalog.components.find(part => part.id === row(role).componentId);
    const pipe = component("branch2-extension"), end = component("branch2-pipe");
    const cut = Math.floor(component("collector-pipe").outerDiameter / 2) + 1;
    assert.deepEqual([pipe.kind, pipe.material, pipe.dn, pipe.pn], ["pipe", material, 25, 16]);
    assert.deepEqual([row("branch2-extension").cutLengthMm, row("branch2-extension").unit, row("branch2-extension").quantity], [cut, "м", 2*cut/1000]);
    assert.equal(row("branch2-extension").cost, 2*cut/1000 * pipe.price);
    assert.deepEqual([end.kind, row("branch2-pipe").unit, row("branch2-pipe").quantity], ["threadEnd", "шт.", 2]);
    assert.equal(result.branchLengthsMm[1], cut + end.lengthMm);
    if (material === "st20") {
      assert.equal(result.branchLengthsMm[1], 105);
      assert.equal(row("painting-branch2").quantity, .210);
    } else assert.equal(row("painting-branch2"), undefined);
    for (const [role,factor] of [["branch2-joint",1.4],["branch2-thread-weld",2]]) {
      const weld = result.welds.find(w => w.role === role);
      assert.equal(weld.count, 2);
      assert.equal(weld.lengthMm, 2 * factor * Math.PI * pipe.outerDiameter);
      assert.equal(weld.cost, weld.lengthMm/1000 * row("welding").unitPrice);
    }
    assert.equal(row("welding").quantity, result.welds.reduce((s,w) => s+w.lengthMm,0)/1000);
    assert.equal(result.price, result.bom.reduce((s,r) => s+r.cost,0));
    assert.equal(currentCollectorLengthRule({...result,branchLengthRule:"branch-connection-v3",branchLengthsMm:[result.branchLengthsMm[0],null]},c),false);
  }
});

test("an eccentric secondary outlet only buys an extension when the blank cannot clear the saddle", () => {
  const catalog = makeCollectorCatalog(source);
  const c = {...config("st20",16,32), type:"suction", eccentric:true, dn:40, stationType:"combined"};
  c.secondary = {...c.primary, dn:25, working:1, reserve:0, connection:"threaded"};
  const noPipe = {...catalog, components:catalog.components.filter(p => !(p.kind === "pipe" && p.dn === 25))};
  const direct = calculateCollector(c,noPipe);
  assert.equal(direct.complete,true,direct.warnings.join("\n"));
  assert.equal(direct.branchLengthsMm[1],38);
  assert.ok(!direct.bom.some(r => r.role === "branch2-extension"));
  assert.ok(!direct.welds.some(w => w.role === "branch2-thread-weld"));
  assert.equal(currentCollectorLengthRule({...direct,branchLengthRule:"branch-connection-v3"},c),true);
  const missing = calculateCollector({...c,dn:125},noPipe);
  assert.equal(missing.branchLengthsMm[1],null);
  assert.equal(missing.price,null);
  assert.ok(missing.warnings.some(w => w.includes("для удлинения")));
});

test("water in an extended outlet follows the two different bores up to the threaded face", async () => {
  const {stationCollectorWaterKg} = await loadTs(new URL("../app/frame-calculation/collector-water.ts",import.meta.url));
  const catalog = makeCollectorCatalog(source);
  const discharge = config(), suction = {...discharge,type:"suction",eccentric:true,dn:125,stationType:"combined",
    secondary:{...discharge.primary,dn:25,working:1,reserve:1,connection:"threaded"}};
  const card = configuration => ({configuration,calculation:calculateCollector(configuration,catalog),status:"complete"});
  const collectors = {suction:card(suction),discharge:card(discharge)};
  const project = {entities:{"station-collectors":collectors}};
  const part = role => catalog.components.find(p => p.id === collectors.suction.calculation.bom.find(r => r.role === role).componentId);
  const pipe = part("branch2-extension"), end = part("branch2-pipe"), main = part("collector-pipe");
  const offset = (main.outerDiameter-pipe.outerDiameter)/2;
  const wettedPipeMm = 67 - Math.sqrt((main.innerDiameter/2)**2-offset**2);
  const water = stationCollectorWaterKg(project,catalog);
  assert.ok(water > 0);
  for (const [piece,length] of [[pipe,wettedPipeMm],[end,38]]) {
    const smaller = {...piece,innerDiameter:piece.innerDiameter-1};
    const changed = {...catalog,components:catalog.components.map(p=>p===piece ? smaller : p)};
    const expected = 2 * length * Math.PI/4 * (piece.innerDiameter**2-smaller.innerDiameter**2) / 1e6;
    assert.ok(Math.abs(water-stationCollectorWaterKg(project,changed)-expected) < 1e-8);
  }
});

test("a published station pin recovers threaded ends from its own component cards and prices", async () => {
  const {withCollectorThreadEnds} = await loadTs(new URL("../app/collector-threaded-outlets.ts", import.meta.url));
  const catalog = makeCollectorCatalog(source);
  const legacy = {...catalog, components:catalog.components.filter(p => p.kind !== "threadEnd")};
  delete legacy.threadEndsIncluded;
  const item = structuredClone(source.items.find(p => p.id === "thread-end:dnru-d270-18512"));
  item.prices[0].amount = 53;
  const restored = withCollectorThreadEnds(legacy, [item]);
  assert.equal(restored.components.filter(p => p.kind === "threadEnd").length, 1);
  assert.equal(restored.components.find(p => p.id === item.id).price, 53);
  assert.equal(withCollectorThreadEnds(restored, []), restored);
  assert.ok(legacy.components.every(p => p.id !== item.id));
});

test("missing valve body, hardware or flange dimensions cannot fall back to flange-pair bolts or minimum lengths", () => {
  for (const mutate of [
    data => { data.items=data.items.filter(item=>!item.fields.some(field=>field.headerPath.at(-1)==="Наименование" && /^(?:Болт|Шпилька) /.test(String(field.value)))); },
    data => { data.items=data.items.filter(item=>!item.fields.some(field=>field.headerPath.at(-1)==="Наименование" && /^Гайка /.test(String(field.value)))); },
    data => { for(const item of data.items.filter(item=>item.catalogId==="фланцы")) item.fields=item.fields.filter(field=>field.column!=="CALC_FLANGE_B"); },
  ]) {
    const data=structuredClone(source);mutate(data);const r=calculateCollector(config(),makeCollectorCatalog(data));
    assert.equal(r.branchLengthsMm[0],null);assert.equal(r.price,null);assert.equal(r.complete,false);
    assert.ok(r.warnings.some(reason=>/Контур 1/.test(reason)));
  }
  const r=calculateCollector(config("st20",16,25),makeCollectorCatalog(source));
  assert.equal(r.branchLengthsMm[0],null);assert.match(r.warnings.join("; "),/отсутствует длина корпуса затвора/);
});

test("old saved calculations remain available for refresh but cannot supply a ready price", () => {
  let p=createProject();Object.assign(p.entities["system-input"],{flowRate:60,workingPumpCount:2,reservePumpCount:1});
  Object.assign(p.entities["station-dn"],{suctionCollectorDn:100,dischargeCollectorDn:100,suctionValveDn:80,dischargeValveDn:80,pn:16,connectionType:"flanged",collectorMaterial:"st20"});
  p=synchronizeCollectors(p);const card=p.entities["station-collectors"].discharge;
  card.calculation=calculateCollector(card.configuration,makeCollectorCatalog(source));delete card.calculation.branchLengthRule;
  card.calculationSourceFingerprint=card.sourceFingerprint;
  card.database={id:"legacy",code:card.code,price:1,calculation:card.calculation};card.databaseStatus="found";
  p=synchronizeCollectors(p);assert.equal(p.entities["station-collectors"].discharge.status,"stale");
  assert.equal(p.entities["station-collectors"].discharge.database.id,"legacy");
  assert.equal(p.entities["station-spec"].items.find(row=>row.option==="dischargeCollector").price,null);
});
