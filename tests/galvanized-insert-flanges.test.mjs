import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from "three";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { loadTs } from "./load-ts.mjs";

const root = new URL("../", import.meta.url);
const load = name => loadTs(new URL(`app/${name}.ts`, root));
const { makeInsertCatalog } = await load("component-insert-catalog");
const { generateInsertCalculations } = await load("component-insert-calculations");
const { insertionGeometryContext } = await load("insertion-geometry-context");
const { prepareInsertionTemplate } = await load("model-editor/insertion-template");
const { flangeHoleCenters } = await load("model-editor/flange-hole-pattern");
const { installedPumpFlange, pumpMatingFlangeBom, pumpMatingFlangeTemplate } = await load("pump-mating-flange");
const { selectAutomaticStationInsertion } = await load("station-insertion-selection");
const { specificationExportRows } = await load("specification-export");
const { stampedPart } = await load("model-editor/stamped-flanges");
const data = JSON.parse(await readFile(new URL("public/component-insert-source.json", root)));
const stock = JSON.parse(await readFile(new URL("data/galvanized-insert-flanges.json", root)));
const catalog = makeInsertCatalog(data), context = insertionGeometryContext(data, catalog);
const request = { dnFrom:15, dnTo:250, materials:["aisi304","st20"], withSensorNipple:false, includeEccentric:true };
const rows = generateInsertCalculations(request, catalog);
const straight = dn => rows.find(r => r.geometry === "straight" && r.material === "aisi304" && r.pn === 16 && r.dnLarge === dn &&
  r.leftConnection === (dn === 25 ? "threaded" : "collar") && r.rightConnection === "collar");
const expected = [
  [25,550,38,38,85,4], [32,550,45,45,100,4], [40,241,51,51,110,4],
  [50,302,60.5,65,125,4], [65,328,79,81,145,8], [80,472,94,94,160,8],
  [100,526,117,121,180,8], [125,1764,136,145,210,8], [150,2311,160,173,240,8],
];

const { makeCollectorCatalog, withCollectorGalvanizedFlanges } = await load("collector-catalog");
const { calculateCollector, currentCollectorLengthRule } = await load("collector-calculations");
const { buildCollectorTemplate } = await load("model-editor/collector-template");
const { lineGeometry } = await load("line-geometry-catalog");
const binding = JSON.parse(await readFile(new URL("public/binding-components.json", root)));
const collectors = makeCollectorCatalog(binding);
const collector = (dn, branchDn) => ({
  type:"discharge", dn, pn:16, material:"aisi304", connection:"flanged", eccentric:false,
  stationType:"fire", jockey:false, simultaneous:false, sectionBreaks:1, instrumentPorts:[],
  primary:{flow:10,working:2,reserve:1,dn:branchDn,pn:16,connection:"flanged",spacing:600}, secondary:null,
});

test("collector ends and both pump circuits use the priced stock ring and a stainless collar for each DN", () => {
  for (const [dn, price, raw, bore] of expected) for (const type of ["suction","discharge"]) {
    const c = {...collector(dn,dn), type, jockey:true};
    c.secondary = {...c.primary, working:1, reserve:0};
    const calculated = calculateCollector(c, collectors);
    const stockRing = stock.parts.find(p => p.dn === dn && !p.pumpSide);
    for (const [role, count] of [["end",2],["branch1",3],["branch2",1]]) {
      const ring = calculated.bom.find(row => row.role === role+"-looseFlange");
      const collar = calculated.bom.find(row => row.role === role+"-collar");
      assert.deepEqual([ring.componentId,ring.quantity,ring.cost],[stockRing.id,count,count*price]);
      assert.equal(ring.source.includes("расточка"), raw !== bore);
      assert.equal(collectors.components.find(p=>p.id===collar.componentId).material,"aisi304");
      assert.equal(collar.quantity,count);
    }
    assert.match(calculated.bom.find(row=>row.role==="section-break-looseFlange").componentId,/^фланцы-006-/);
    if (dn === 25) assert.ok(calculated.warnings.some(w => w.includes("017W")));
    else assert.equal(calculated.complete,true,calculated.warnings.join("\n"));
  }
});

test("collector selection respects pressure, material, threaded ends and the range and fails closed for missing stock", () => {
  const c = collector(200,65);
  const mixed = calculateCollector(c,collectors);
  assert.match(mixed.bom.find(row=>row.role==="end-looseFlange").componentId,/^фланцы-006-/);
  assert.equal(mixed.bom.find(row=>row.role==="branch1-looseFlange").componentId,"фланцы-004-r0079");
  assert.equal(currentCollectorLengthRule({...mixed,branchLengthRule:"branch-connection-v4"},c),false);
  for (const patch of [{material:"st20"}, {pn:25}, {pn:10}, {primary:{...c.primary,pn:10}},
    {dn:20,primary:{...c.primary,dn:20}}, {dn:25,connection:"threaded",primary:{...c.primary,dn:25,connection:"threaded"}}]) {
    const other={...c,...patch}, r=calculateCollector(other,collectors);
    assert.ok(!r.bom.some(row=>row.componentId?.startsWith("фланцы-004-")));
    assert.ok(currentCollectorLengthRule({...r,branchLengthRule:"branch-connection-v4"},other));
  }
  const missing={...collectors, components:collectors.components.filter(p=>p.id!=="фланцы-004-r0079")};
  const r=calculateCollector(c,missing);
  assert.equal(r.price,null);
  assert.equal(r.bom.find(row=>row.role==="branch1-looseFlange").componentId,null);
  assert.ok(r.warnings.some(w=>/ПФСОР Ц DN65 PN16/.test(w)));
  const legacy={...missing, components:missing.components.filter(p=>!p.id.startsWith("фланцы-004-"))};
  delete legacy.galvanizedValveBolts;
  const restored=withCollectorGalvanizedFlanges(legacy,binding);
  assert.deepEqual(calculateCollector(c,restored).bom,mixed.bom);
  assert.equal(withCollectorGalvanizedFlanges(restored,binding),restored);
});

test("collector 3D uses the catalogued eight-hole DN65 branch and the finished DN150 end bore", () => {
  const c=collector(150,65), calculation=calculateCollector(c,collectors);
  const ids=new Set(calculation.bom.map(row=>row.componentId));
  const items=Object.fromEntries(data.items.filter(part=>ids.has(part.id)).map(part=>[part.id,lineGeometry(part,catalog,context)]));
  const t=buildCollectorTemplate({configuration:c,calculation},{version:1,revision:"test",items,issues:[]},[],"discharge");
  for (const dn of [65,150]) {
    const ring=stock.parts.find(part=>part.dn===dn && !part.pumpSide);
    const pieces=t.pieces.filter(p=>p.componentId===ring.id);
    assert.equal(pieces.length,dn===65?3:2);
    for (const p of pieces) {
      assert.equal(p.shape.stampedHash,ring.sourceHash);
      assert.deepEqual([p.shape.innerMm,p.shape.boltHoles,p.shape.boltCircleMm],[ring.dimensions.innerMm,8,ring.dimensions.boltCircleMm]);
    }
  }
});

test("the workbook purchase, nonblocking boring notes and drawn loose rings agree at each end", () => {
  for (const [dn,price,raw,bore,circle,n] of expected) {
    const model = stock.parts.find(p => p.dn === dn && !p.pumpSide), row = straight(dn);
    const rings = row.bom.filter(p => p.kind === "looseFlange"), template = prepareInsertionTemplate(row, context);
    assert.ok(row.complete && row.price > 0, row.name);
    assert.equal(rings.length, dn === 25 ? 1 : 2);
    assert.equal(catalog.parts.find(p => p.id === model.id).material, "st20");
    for (const p of rings) {
      assert.equal(p.componentId, model.id);
      assert.match(p.name,/ПФСОР Ц/);
      assert.equal(p.quantity, 1); assert.equal(p.cost, price);
    }
    const notes = row.assumptions?.filter(a => a.code === "loose-flange-boring") ?? [];
    assert.equal(notes.length, raw === bore ? 0 : rings.length);
    const shapes = template.geometry.pieces.filter(p => p.id.endsWith("-loose"));
    assert.equal(shapes.length, rings.length);
    for (const p of shapes) {
      assert.equal(p.shape.stampedHash, model.sourceHash);
      assert.equal(stampedPart(p.shape).finish, "galvanized");
      assert.deepEqual([p.shape.innerMm,p.shape.boltCircleMm,p.shape.boltHoles],[bore,circle,n]);
    }
  }
  for (const r of rows.filter(r => r.material === "st20" || r.pn !== 16 || r.dnLarge <= 20))
    assert.ok(!r.bom.some(p => p.componentId?.startsWith("фланцы-004-")));
  const mixed = rows.find(r => r.dnLarge === 200 && r.dnSmall === 150 && r.material === "aisi304" && r.pn === 16);
  assert.equal(mixed.bom.find(p => p.role === "left-looseFlange").componentId, "фланцы-006-r0121");
  assert.equal(mixed.bom.find(p => p.role === "right-looseFlange").componentId, "фланцы-004-r0083");
});

test("DN150 remains ready and its boring and drilling note reaches the station specification export", () => {
  const calculation = straight(150);
  const snapshot = { version:1,id:"dn150",identityKey:calculation.identityKey,revision:1,catalogVersion:catalog.version,
    currentCatalogVersion:catalog.version,pricedAt:"2026-11-27",calculation };
  const item = {id:"calculated-insertion:dn150",catalogId:"ответные-части",family:calculation.name,fields:[],prices:[],calculatedInsertion:snapshot};
  const end = { dn:150,connection:"collar" };
  const requirement = { location:"discharge:valve",purpose:"between-valves",geometry:"straight",material:"aisi304",pn:16,from:end,to:end };
  const selection = selectAutomaticStationInsertion([item], requirement);
  assert.equal(selection.technicalStatus,"ready");
  const reports = specificationExportRows([{ name:item.family,section:"discharge",details:"DN150",unit:"шт.",price:calculation.price,
    quantity:1,status:"selected",technicalStatus:selection.technicalStatus,technicalNotes:selection.findings.map(f=>f.message),
    insertionAssembly:{accounting:"assembly",snapshot,reversed:false},insertionRequirement:requirement }],[{ title:"Обвязка",sections:[{ id:"discharge" }] }]);
  const exported = reports.find(r => r.kind === "item");
  assert.match(exported.cells[7],/Ø160 мм требуется расточка под воротник до Ø173 мм/);
  assert.match(exported.cells[7],/8 отверстий на окружности Ø240/);
  assert.equal(exported.cells[5], calculation.price);
});

test("both DN65 pump drillings are real galvanized stock geometries", () => {
  const calculation = straight(65);
  const a = { snapshot:{ calculation }, reversed:false,pumpFlangeExecution:"dn65-pn16-four-hole" };
  const installed = installedPumpFlange(a), bom = pumpMatingFlangeBom(a, calculation.bom);
  assert.equal(bom.find(p=>p.role==="left-looseFlange").componentId,installed.id);
  const t = pumpMatingFlangeTemplate(prepareInsertionTemplate(calculation,context),a);
  const left=t.geometry.pieces.find(p=>p.id==="left-loose"),right=t.geometry.pieces.find(p=>p.id==="right-loose");
  assert.equal(stampedPart(left.shape).finish,"galvanized");
  assert.deepEqual([left.shape.boltHoles,right.shape.boltHoles,left.shape.boltCircleMm,left.shape.innerMm],[4,8,145,81]);
});

test("all ten delivered STEP and STL files agree with the manifest, centre bore and drilling axes", async () => {
  assert.equal(stock.parts.length,10);
  for (const p of stock.parts) {
    const [step,stl] = await Promise.all([readFile(new URL("data/"+p.source,root)),readFile(new URL("public"+p.meshUrl,root))]);
    const sha = b => createHash("sha256").update(b).digest("hex");
    assert.equal(sha(step),p.sourceHash); assert.equal(sha(stl),p.meshHash);
    const geo = new STLLoader().parse(stl.buffer.slice(stl.byteOffset,stl.byteOffset+stl.byteLength));
    geo.computeBoundingBox(); const box=geo.boundingBox;
    assert.ok(Math.abs(box.min.x)<.01 && Math.abs(box.max.x-p.dimensions.lengthMm)<.01);
    const mesh=new Mesh(geo,new MeshBasicMaterial({ side:DoubleSide }));
    const crosses=(y,z)=>new Raycaster(new Vector3(-1,y,z),new Vector3(1,0,0)).intersectObject(mesh).length>0;
    assert.equal(crosses(p.dimensions.innerMm/2-.3,0),false,p.name);
    assert.equal(crosses(p.dimensions.innerMm/2+.3,0),true,p.name);
    for(const [,y,z] of flangeHoleCenters(p.dimensions)) assert.equal(crosses(y,z),false,p.name);
    mesh.material.dispose(); geo.dispose();
  }
});
