import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { fixture, sync, rows, resources, load, json, choose, parseProjectConfig } from "./fixtures/station-specification.mjs";
import { component, insertionDesign, generateInsertCalculations, catalog, source } from "./fixtures/station-insertions.mjs";
import { loadTs } from "./load-ts.mjs";
const model = await load("model-editor/model");
const { executeGeometry, GEOMETRY_OPERATION } = await load("node-tools/geometry-nodes");
const { insertionOrientations } = await load("station-insertion-selection");
const { calculateCollector } = await load("collector-calculations");
const { lineGeometry } = await load("line-geometry-catalog");
const { lineGeometryIds, specificationModels } = await load("model-editor/specification-models");
const { cadContents } = await load("cad-export");
const { specificationHasPrice, requiredSpecificationNodes } = await load("specification-readiness");
const { specificationExportRows } = await load("specification-export");
const profiles = await json("public/model-assets/manifest.json"), cache = new Map();
globalThis.__fireInsertHash = v => createHash("sha256").update(v).digest("hex");
const server=await loadTs(new URL("../app/component-insert-3d-server.ts",import.meta.url),{
  [new URL("../app/auth-server.ts",import.meta.url).href]: "export const sha256=async v=>globalThis.__fireInsertHash(v);",
});
const context=server.insertionGeometryContext(source,catalog);
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} != ${b}`);
const sets=p=>rows(p).filter(r=>/^primary-sensor-/.test(r.assemblyRole??""));
const mounted=a=>a.components.filter(c=>c.instrumentMount?.kind==="fire-insertion");
function initial({type="fire",working=2,reserve=1,vibration=false,secondary=false,material,pumpId="318",pressureChecksEnabled=true,head}={}){
  let p=fixture();Object.assign(p.entities["station-settings"],{stationType:type,vibrationCompensators:vibration,jockeyPump:secondary&&type==="fire",pressureChecksEnabled});
  if(material)p.entities["station-dn"].collectorMaterial=material;
  choose(p,pumpId,working,reserve);if(secondary)choose(p,pumpId,2,1,true);
  if(head!==undefined)p.entities["system-input"].head=head;
  return sync(p);
}
async function prepared(options={}){
  let p=initial(options);const selected=[];
  for(const row of rows(p).filter(r=>r.insertionRequirement)){
    const need=row.insertionRequirement,key=JSON.stringify([need.from.dn,need.to.dn,need.material,need.withSensorNipple]);
    if(!cache.has(key))cache.set(key,generateInsertCalculations({dnFrom:Math.min(need.from.dn,need.to.dn),dnTo:Math.max(need.from.dn,need.to.dn),materials:[need.material],withSensorNipple:need.withSensorNipple,includeEccentric:true},catalog));
    const c=cache.get(key).find(c=>c.complete&&insertionOrientations(component(c),need).length);
    assert.ok(c,JSON.stringify(need));selected.push(component(c,row.assemblyRole));
    (p.entities["station-dn"].insertionDesigns??={})[need.location]=insertionDesign(c);
  }
  const data={...resources,components:{...resources.components,items:[...resources.components.items,...selected]}};
  p=sync(p,data);
  for(const side of ["suction","discharge"]){const card=p.entities["station-collectors"][side];card.calculation=calculateCollector(card.configuration,resources.components.collectorCatalog);}
  const items=new Map([...data.components.items,...source.items].map(r=>[r.id,r]));
  const lines={version:1,revision:"fire-insert-test",items:{},issues:[]};
  for(const id of lineGeometryIds(p)){
    const item=items.get(id);if(!item)continue;const g=lineGeometry(item,catalog,context);
    if(item.calculatedInsertion){const t=await server.insertion3d(item.calculatedInsertion.calculation,source,catalog,{id:item.calculatedInsertion.id,revision:1});Object.assign(g,{template:t,length:t.geometry.totalLengthMm,ports:t.geometry.ports,bounds:t.geometry.bounds,issues:[...t.issues,...t.warnings],fidelity:"parametric"});}
    lines.items[id]=g;
  }
  return {p,data,lines,assembly:model.buildAssembly(p,data.pumps,profiles,lines)};
}

test("two working fire pumps enable an air-vent relay and bush for every main branch", () => {
  for (const type of ["utility","smart","fire","combined"]) for (const working of [1,2,3]) for (const reserve of [0,1,3]) {
    const p = initial({type,working,reserve,secondary:type==="fire"||type==="combined"});
    const required = ["fire","combined"].includes(type) && working >= 2;
    assert.equal(sets(p).length, required ? 3 : 0, JSON.stringify({type,working,reserve}));
    assert.ok(!rows(p).some(r => r.assemblyRole?.startsWith("secondary-sensor-")));
    assert.ok(!rows(p).some(r => r.insertionRequirement?.withSensorNipple || r.insertionAssembly?.sensorConnection));
    if (!required) continue;
    for (const role of ["bush","relay"]) assert.equal(sets(p).find(r => r.assemblyRole === `primary-sensor-${role}`).quantity, working + reserve);
    close(sets(p).find(r => r.assemblyRole.endsWith("seals")).quantity, (working + reserve) * .2);
    assert.ok(!sets(p).some(r => /кран/i.test(r.name)));
  }
});

test("the relay kit and ordinary hydraulic insertions keep their own prices after export and reload", async () => {
  const {p,data} = await prepared();
  const inserts = rows(p).filter(r => r.section === "discharge" && r.insertionAssembly);
  assert.ok(inserts.length > 0);
  for (const row of inserts) {
    assert.equal(row.insertionAssembly.snapshot.calculation.withSensorNipple, false);
    assert.ok(!row.insertionAssembly.snapshot.calculation.bom.some(part => /^sensor-(plug|nipple)$/.test(part.role)));
    assert.equal(row.price, row.insertionAssembly.snapshot.calculation.price);
  }
  const exportRows = specificationExportRows(sets(p), [{title:"Напор",sections:[{id:"discharge"}]}]);
  for (const row of sets(p)) {
    assert.ok(specificationHasPrice(row));
    const item = exportRows.find(r => r.kind === "item" && r.cells[1] === row.name);
    assert.ok(item);
    close(item.cells[5], row.quantity * row.price);
  }
  const restored = sync(parseProjectConfig(JSON.parse(JSON.stringify(p))), data);
  assert.deepEqual(sets(restored).map(r => [r.assemblyRole,r.price,r.quantity]), sets(p).map(r => [r.assemblyRole,r.price,r.quantity]));
  for (const node of requiredSpecificationNodes(restored).filter(n => /^primary-sensor-/.test(n.id))) {
    assert.equal(rows(restored).filter(node.matches).reduce((s,r) => s + r.quantity, 0), node.quantity);
  }
});

test("relay kits are absent from 3D, staging, hydraulic branches and CAD", async () => {
  for (const material of ["st20","aisi304"]) for (const vibration of [false,true]) {
    const {p,assembly} = await prepared({vibration,material});
    const positions = new Set(sets(p).map(r => r.position));
    assert.equal(mounted(assembly).length, 0);
    assert.ok(!specificationModels(p).some(item => positions.has(item.position)));
    assert.ok(!assembly.components.some(c => c.line?.role.startsWith("primary-sensor-") || sets(p).some(r => c.id.startsWith(`spec-${r.position}-`))));
    const branches = assembly.components.filter(c => c.line?.side === "discharge" && c.insertion);
    assert.ok(branches.length > 0);
    assert.ok(branches.every(c => !c.ports.some(p => p.id === "sensor") && !c.insertion.template.geometry.pieces.some(piece => piece.id === "sensor-nipple")));
    const {instances} = cadContents(assembly, rows(p));
    assert.ok(!instances.some(item => positions.has(item.specPosition) || item.geometry.kind === "insertion-nipple"));
    if (process.env.FIRE_INSERT_PREVIEW && !vibration && material === "aisi304") await writeFile(process.env.FIRE_INSERT_PREVIEW,JSON.stringify({assembly,project:p}));
  }
});

test("an old mounted relay and staged copy disappear on opening and export; the updated hydraulic body keeps its saved placement", async () => {
  const {p,assembly} = await prepared();
  const legacy = structuredClone(assembly);
  const parent = legacy.components.find(c => c.line?.side === "discharge" && c.insertion);
  const template = parent.insertion.template;
  template.geometry.pieces.push({...template.geometry.pieces[0], id:"sensor-nipple"});
  parent.line.manualGeometry = true;
  parent.position = [51,62,73];
  const sample = legacy.components.find(c => c.instrumentMount?.role === "valve");
  const relayRow = sets(p).find(r => r.assemblyRole === "primary-sensor-relay");
  const obsolete = {...structuredClone(sample), id:parent.id+"-sensor-relay", equipmentId:relayRow.equipmentId,
    instrumentMount:{...sample.instrumentMount, kind:"fire-insertion", role:"relay", parentId:parent.id, portId:"sensor", specPosition:relayRow.position, manual:true}};
  const staged = {...obsolete, name:`${relayRow.name} · ${relayRow.position}.1`, id:`spec-${relayRow.position}-equipment:${relayRow.equipmentId}-0`, sourceKey:"equipment:"+relayRow.equipmentId, instrumentMount:undefined};
  const oldStaged = [
    ["Реле давления РД-2Р · напорная вставка", relayRow.equipmentId],
    ["Футорка 1/2 НР–1/4 ВР · над краном вставки", sets(p).find(r => r.assemblyRole === "primary-sensor-bush").equipmentId],
    ["Кран LD Pride 44.15.В-В.С.Б DN15 PN40 · сгон вставки", sample.equipmentId],
  ].map(([name,equipmentId],i) => ({...staged, name:`${name} · 04.99${i}.1`, equipmentId,
    id:`spec-04.99${i}-equipment:${equipmentId}-0`, sourceKey:"equipment:"+equipmentId}));
  const manual = {...oldStaged[0], id:"manual-relay", sourceKey:"manual"};
  legacy.components.push(obsolete, staged, ...oldStaged, manual);
  const outdatedIds = new Set([obsolete.id,staged.id,...oldStaged.map(c => c.id)]);
  legacy.lineJoints.push({id:"kip-joint-fire-test", a:{componentId:parent.id,portId:"sensor"}, b:{componentId:obsolete.id,portId:"inlet"}, kind:"thread", overlap:8, provisional:true});
  const {instances} = cadContents(legacy, rows(p));
  assert.ok(!instances.some(i => outdatedIds.has(i.componentId) || i.geometry.kind === "insertion-nipple"));
  const withoutSpec = model.normalizeEditor({...model.emptyEditor(),assembly:legacy}).assembly;
  assert.ok(oldStaged.every(old => !withoutSpec.components.some(c => c.id === old.id)));
  assert.ok(withoutSpec.components.some(c => c.id === manual.id));
  const project = structuredClone(p);
  project.entities["station-model"].editor = {...model.emptyEditor(), assembly:legacy, selectedId:obsolete.id};
  // The geometry node reads its own saved workspace parameter even when the
  // station specification has already been recalculated and its CAD is offline.
  const geometryNode = bound => executeGeometry({id:"geometry",operation:GEOMETRY_OPERATION},
    {enabled:true,data:{project:p,pumps:[]},binding:{value:bound}}, {role:"pro"}).value.geometry.model;
  const bound = project.entities["station-model"];
  const cleaned = geometryNode(bound);
  assert.ok(cleaned.editor.assembly.components.every(c => !outdatedIds.has(c.id)));
  assert.ok(cleaned.editor.assembly.components.some(c => c.id === manual.id));
  assert.ok(!cleaned.editor.assembly.components.find(c => c.id === parent.id).insertion);
  assert.equal(cleaned.editor.selectedId,null);
  assert.equal(geometryNode(cleaned),cleaned);
  assert.ok(bound.editor.assembly.components.some(c => c.id === obsolete.id));
  const editor = parseProjectConfig(JSON.parse(JSON.stringify(project))).entities["station-model"].editor;
  assert.equal(editor.selectedId,null);
  const reopened = editor.assembly;
  assert.ok(!reopened.components.some(c => outdatedIds.has(c.id)));
  assert.ok(!reopened.lineJoints.some(j => j.id === "kip-joint-fire-test"));
  assert.ok(reopened.components.some(c => c.id === manual.id));
  assert.ok(!reopened.components.find(c => c.id === parent.id).insertion);
  const repaired = model.recoverLostInsertions(reopened,assembly,rows(p));
  const body = repaired.components.find(c => c.id === parent.id);
  assert.deepEqual(body.position,parent.position);
  assert.deepEqual(body.insertion.template,assembly.components.find(c => c.id === parent.id).insertion.template);
  assert.equal(mounted(repaired).length,0);
});

test("combined stations keep mounted collector transducers and priced main-pump relays", async () => {
  const {p,assembly} = await prepared({type:"combined",pumpId:"nu-34f0554f7dc091e4",working:3,reserve:1,secondary:true,material:"aisi304",head:60});
  const sensors = assembly.components.filter(c => c.instrumentMount?.role === "transducer");
  assert.equal(sensors.length,2);
  for (const sensor of sensors) {
    assert.equal(sensor.equipmentId,"station-v11-oni-ppt10-16");
    assert.ok(sensor.meshUrl && !sensor.hidden);
    const joint = assembly.lineJoints.find(j => j.b.componentId === sensor.id);
    close(model.distance(model.portPoint(assembly,joint.a),model.portPoint(assembly,joint.b)),joint.overlap);
  }
  const row = sets(p).find(r => r.assemblyRole === "primary-sensor-relay");
  assert.equal(row.equipmentId,"кипиа-002-r0015");
  assert.equal(row.quantity,4);
  assert.ok(row.price > 0);
  assert.equal(row.technicalStatus,"ready");
  assert.match(row.details,/клапан сброса воздуха/i);
  assert.equal(mounted(assembly).length,0);
  if (process.env.KIP_MAX_HEAD_PREVIEW) await writeFile(process.env.KIP_MAX_HEAD_PREVIEW,JSON.stringify({assembly,project:p}));
});
