import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { loadTs } from "./load-ts.mjs";
const json = async p => JSON.parse(await readFile(new URL(p, import.meta.url), "utf8"));
const model = await loadTs(new URL("../app/model-editor/model.ts", import.meta.url));
const { addLineAssemblies, mountingRotation } = await loadTs(new URL("../app/model-editor/line-assembly.ts", import.meta.url));
const { createProject, parseProjectConfig } = await loadTs(new URL("../app/project-config.ts", import.meta.url));
const { synchronizeCollectors } = await loadTs(new URL("../app/collector-project.ts", import.meta.url));
const { makeCollectorCatalog } = await loadTs(new URL("../app/collector-catalog.ts", import.meta.url));
const { calculateCollector } = await loadTs(new URL("../app/collector-calculations.ts", import.meta.url));
const { lineGeometryIds } = await loadTs(new URL("../app/model-editor/specification-models.ts", import.meta.url));
const { makeInsertCatalog } = await loadTs(new URL("../app/component-insert-catalog.ts", import.meta.url));
const { applyInsertPipeFlangeOffset } = await loadTs(new URL("../app/component-insert-calculations.ts", import.meta.url));
const { baseFlangeFaceToPipeEndMm } = await loadTs(new URL("../app/base-values.ts", import.meta.url));
const { lineGeometry } = await loadTs(new URL("../app/line-geometry-catalog.ts", import.meta.url));
const { suctionCatalogItems } = await loadTs(new URL("../app/suction-catalog.ts", import.meta.url));
const pumps = await json("../public/pumps.json"), profiles = await json("../public/model-assets/manifest.json"), binding = await json("../public/binding-components.json");
const db = { ...binding, items: [...binding.items, ...suctionCatalogItems], collectorCatalog: makeCollectorCatalog(binding) };
const {refreshSuctionSpecification:refresh}=await loadTs(new URL("../app/station-hydraulic-calculation.ts",import.meta.url));

const empty = { version: 1, revision: "test", items: {}, issues: [] };
function station(id = "nu-b1879e1e3807d907", dn = 40, discharge = 32, connection = "threaded") {
  const p = createProject("Обвязка", { id: "line-test", timestamp: "2026-10-26T00:00:00Z" });
  Object.assign(p.entities["system-input"], { selectedPumpId: id, calculated: true, flowRate: 21, head: 18, staticHead: 0, workingPumpCount: 2, reservePumpCount: 1 });
  Object.assign(p.entities["station-settings"], { inletHead: 10, stationType: "utility", dendorValves: true });
  Object.assign(p.entities["station-dn"], { suctionValveDn: dn, dischargeValveDn: discharge, connectionType: connection, suctionValveType: connection === "threaded" ? "ball" : "butterfly", dischargeValveType: connection === "threaded" ? "ball" : "butterfly", pn: 16,
    pumpSuctionPort: { pumpId: id, dn, connection, source: "Явно задано в проекте" }, pumpDischargePort: { pumpId: id, dn: discharge, connection, source: "Явно задано в проекте" } });
  return refresh(synchronizeCollectors(p), db, true);
}
const build = (p, data = empty, pr = profiles) => model.buildAssembly(p, pumps, pr, data);
const close = (a, b) => assert.ok(Math.abs(a-b) < 1e-6, `${a} != ${b}`);
const vecClose = (a,b) => a.forEach((v,i) => close(v,b[i]));

for (const side of ["suction", "discharge"]) for (const reversed of [false, true]) for (const reducer of [false, true]) {
  test(`saved ${reducer ? "reducer" : "RF insertion"} mounts the selected end: ${side}, reversed=${reversed}`, () => {
    const p = station("9", 50, 50, "flanged"), id = "calculated-insertion:orientation";
    p.entities["station-spec"].items = [];
    const base = build(p);
    const ports = [
      { id: "left", point: [0,0,0], axis: [-1,0,0], dn: reducer ? 80 : 50, connection: reducer ? "collar" : "threaded" },
      { id: "right", point: [120,0,reducer ? -15 : 0], axis: [1,0,0], dn: 50, connection: "collar" },
    ];
    p.entities["station-spec"].items = [{ position: "04.40", section: side, assemblyRole: reducer ? "primary-reducer" : "primary-adapter", equipmentId: id,
      name: "Расчётная вставка", quantity: 3, unit: "шт.", details: "PN16", status: "selected", insertionAssembly: { reversed } }];
    const template = { geometry: { ports, pieces: [] } };
    const data = { ...empty, items: { [id]: { equipmentId: id, revision: "1", source: "fixture", kind: reducer ? "reducer" : "pipe", length: 120, ports, template, fidelity: "parametric", issues: [] } } };
    const a = addLineAssemblies(base, p, profiles, data);
    for (const pump of a.components.filter(c => c.kind === "pump")) {
      const c = a.components.find(c => c.line?.pumpId === pump.id && c.line.side === side);
      const near = ports[reversed ? 1 : 0], far = ports[reversed ? 0 : 1], nozzle = pump.ports.find(p => p.id === (side === "suction" ? "inlet" : "outlet"));
      assert.deepEqual(c.line.ports, [near.id, far.id]);
      vecClose(model.worldPoint(c, near.point), model.worldPoint(pump, nozzle.point));
      vecClose(model.rotate(near.axis, c.rotation), model.rotate(nozzle.axis, pump.rotation).map(v => -v));
      assert.equal(a.lineJoints.find(j => j.b.componentId === c.id).b.portId, near.id);
    }
  });
}

test("the last discharge branch alone carries the side-facing tank insertion and anchors the floor tank", async () => {
  const {addTankConnections} = await loadTs(new URL("../app/model-editor/tank-assemblies.ts", import.meta.url));
  const p = station("9",50,50,"flanged");
  p.entities["station-spec"].items=[];
  Object.assign(p.entities["station-settings"],{membraneTank:true,membraneTankVolume:50});
  const base=build(p), pumps=base.components.filter(c=>c.kind==="pump"),last=pumps.at(-1);
  const ordinaryId="calculated-insertion:ordinary",tankId="calculated-insertion:tank";
  const ends=[{id:"left",point:[0,0,0],axis:[-1,0,0],dn:50,connection:"flanged"},{id:"right",point:[120,0,0],axis:[1,0,0],dn:50,connection:"flanged"}];
  const row={section:"discharge",unit:"шт.",details:"PN16",status:"selected",name:"Вставка",insertionAssembly:{reversed:true}};
  p.entities["station-spec"].items=[
    {...row,position:"04.01",pumpPlacement:"except-last",quantity:2,assemblyRole:"primary-between-valves-insertion",equipmentId:ordinaryId},
    {...row,position:"04.02",pumpPlacement:"last",quantity:1,assemblyRole:"primary-tank-between-valves-insertion",equipmentId:tankId,
      insertionRequirement:{purpose:"between-valves",tankConnection:true,geometry:"straight",from:{dn:50,connection:"flanged"},to:{dn:50,connection:"flanged"}}},
    {position:"04.03",section:"discharge",quantity:1,assemblyRole:"discharge:tank",equipmentId:"мембранный-бак-001-r0005",hydraulicAssembly:{parts:[]}},
  ];
  const item=(id,ports,kind="straight")=>({equipmentId:id,revision:"1",source:"test",kind:"pipe",length:120,ports,template:{source:{recordId:id},geometry:{kind,ports,pieces:[]}},fidelity:"parametric",issues:[]});
  const port={id:"tank",point:[60,65,0],axis:[0,1,0],dn:25,connection:"threaded",thread:"G1",gender:"male",purpose:"tank"};
  const data={...empty,items:{[ordinaryId]:item(ordinaryId,ends),[tankId]:item(tankId,[...ends,port])}};
  const assembly=addTankConnections(addLineAssemblies(base,p,profiles,data),p);
  const takeoffs=assembly.components.filter(c=>c.ports.some(port=>port.purpose==="tank"));
  assert.equal(takeoffs.length,1);
  const inserted=takeoffs[0],outlet=inserted.ports.find(port=>port.id==="tank");
  assert.equal(inserted.line.pumpId,last.id);assert.equal(inserted.line.side,"discharge");
  assert.equal(inserted.line.quantity,1);assert.equal(inserted.line.auxiliary,false);assert.equal(inserted.line.sequence,55);
  assert.equal(outlet.occupiedBy,"tank");vecClose(model.rotate(outlet.axis,inserted.rotation),[0,1,0]);
  assert.equal(assembly.components.filter(c=>c.equipmentId===ordinaryId&&c.line.quantity===1&&!c.line.auxiliary).length,2);
  const tank=assembly.components.find(c=>c.tankMount?.volume===50);
  assert.equal(tank.tankMount.parentId,inserted.id);assert.equal(tank.tankMount.portId,"tank");assert.ok(!tank.orphaned);
  assert.equal(port.occupiedBy,undefined);
  const previous={...inserted,id:"old-ordinary-nipple",locked:true,insertion:undefined,line:{...inserted.line,role:"primary-between-valves-nipple"}};
  const replaced=model.mergeAssembly({...base,components:[...base.components,previous]},assembly);
  assert.ok(!replaced.components.some(c=>c.id===previous.id));

  p.entities["station-spec"].items[1].insertionAssembly.reversed=false;
  const forward=addLineAssemblies(base,p,profiles,data).components.find(c=>c.equipmentId===tankId);
  vecClose(model.rotate(forward.ports.find(p=>p.id==="tank").axis,forward.rotation),[0,1,0]);
  const reducerEnds=[ends[0],{...ends[1],dn:32},port];
  const archive={...data,items:{...data.items,[tankId]:item(tankId,reducerEnds,"concentric")}};
  const historical=addTankConnections(addLineAssemblies(base,p,profiles,archive),p);
  const reducer=historical.components.find(c=>c.equipmentId===tankId);
  assert.equal(reducer.insertion.template.geometry.kind,"concentric");
  assert.equal(reducer.ports.find(p=>p.id==="tank").occupiedBy,undefined);
  assert.equal(historical.components.find(c=>c.tankMount?.volume===50).tankMount.parentId,last.id);

  p.entities["station-settings"].membraneTankVolume=8;
  const smallTank=addLineAssemblies(base,p,profiles,data);
  assert.ok(!smallTank.components.some(c=>c.ports.some(p=>p.id==="tank"&&p.occupiedBy==="tank")));
});

test("a mandatory insertion with no selection or no mounting geometry stops the physical chain", () => {
  const p = station("9",50,50,"flanged");
  const row = { position: "03.40", section: "suction", assemblyRole: "primary-adapter", name: "Нет вставки", quantity: 3, unit: "шт.", details: "", status: "clarify",
    insertionRequirement: { from: {dn:80,connection:"collar"}, to: {dn:50,connection:"threaded"} } };
  const valve = p.entities["station-spec"].items.find(r => r.option === "primarySuctionValve");
  for (const equipmentId of [undefined, "calculated-insertion:missing-geometry"]) {
    p.entities["station-spec"].items = [{ ...row, equipmentId }, valve];
    const a = build(p);
    const placeholders = a.components.filter(c => c.line?.role === "primary-adapter");
    assert.equal(placeholders.length, 3);
    assert.ok(placeholders.every(c => c.line.issues.some(i => i.includes("Сборка ветви остановлена"))));
    assert.ok(!a.lineJoints.some(j => j.id.includes("suction")));
    assert.ok(!a.components.some(c => c.line?.role === "primarySuctionValve"));
  }
});

test("collar sealing faces mate to flanges, while collar weld ends and threads remain incompatible", () => {
  const a = build(station());
  const first = a.components.find(c => c.kind === "pump"), second = structuredClone(first);
  second.id = "joint-test"; second.position = [...first.position];
  first.ports = [{id:"face",point:[0,0,0],axis:[1,0,0],dn:50,connection:"flanged",plane:"mating-face"}];
  second.ports = [{id:"face",point:[0,0,0],axis:[-1,0,0],dn:50,connection:"collar",plane:"mating-face"}];
  const assembly={...a,components:[first,second],lineJoints:[{id:"joint",a:{componentId:first.id,portId:"face"},b:{componentId:second.id,portId:"face"},kind:"face",overlap:0,provisional:false}]};
  const mismatch=()=>model.connectionIssues(assembly).filter(i=>i.message.includes("типы соединения стыка"));
  assert.equal(mismatch().length,0);
  second.ports[0].plane="weld-end";assert.equal(mismatch().length,1);
  second.ports[0].plane="thread-reference";second.ports[0].connection="threaded";assert.equal(mismatch().length,1);
});

test("size-only inch labels do not conflict with the same G size or authorize measured threaded overlap", async () => {
  const {pipeThreadConflict,pipeThreadDesignation}=await loadTs(new URL("../app/model-editor/line-types.ts",import.meta.url));
  assert.equal(pipeThreadConflict('2"','G2'),false);
  assert.equal(pipeThreadConflict('1 1/2"','G 1 1/2'),false);
  assert.equal(pipeThreadConflict('2"','G1 1/2'),true);
  assert.equal(pipeThreadConflict('R2','G2'),true);
  assert.equal(pipeThreadDesignation('2"'),undefined,"size-only label must not become evidence for thread engagement");
});
async function realLineCatalog(p) {
  const source = await json("../public/component-insert-source.json");
  const catalog = applyInsertPipeFlangeOffset(makeInsertCatalog(source),baseFlangeFaceToPipeEndMm(p.entities["station-settings"].baseValues?.values));
  const { insertionGeometryContext } = await loadTs(new URL("../app/component-insert-3d-server.ts", import.meta.url), {
    [new URL("../app/auth-server.ts", import.meta.url).href]: "export const sha256 = async () => 'unused';",
  });
  const context = insertionGeometryContext(source, catalog), items = new Map([...binding.items, ...source.items, ...suctionCatalogItems].map(i=>[i.id,i]));
  return {...empty, items:Object.fromEntries(lineGeometryIds(p).filter(id=>items.has(id)).map(id=>[id,lineGeometry(items.get(id),catalog,context)]))};
}

test("CRV selects both isolation valves and the check valve, attaches their branches and exports the same STEP", async () => {
  const {fixture, resources, rows, sync} = await import("./fixtures/station-specification.mjs");
  const {cadContents} = await loadTs(new URL("../app/cad-export.ts",import.meta.url));
  const sources = pumps.filter(p => p.series === "CRV" && p.model.startsWith("CRV 32-"));
  for (const suffix of ["C","B","N"]) {
    const legacy = sources.find(p => p.model.split(" ")[1].endsWith(suffix) && !p.model.split(" ")[1].endsWith("CN"));
    const pump = {...legacy,id:"VANDJORD:CRV:"+legacy.article,execution:legacy.model,catalogSource:"pump_catalog_v2"};
    const project = fixture();
    Object.assign(project.entities["system-input"], {selectedPumpId:pump.id,selectedPumpModel:pump.model,
      flowRate:2*pump.nominalFlow,workingPumpCount:2,reservePumpCount:0});
    const p = sync(project,{...resources,pumps:[pump]});
    const valves = ["primarySuctionValve","primaryDischargeValve","primaryCheckValve"].map(option => rows(p).find(r=>r.option===option));
    assert.ok(valves.every(r=>r?.equipmentId && r.status==="selected"),pump.model);
    const lines = await realLineCatalog(p);
    const a = model.buildAssembly(p,[pump],profiles,lines);
    const placed = a.components.filter(c=>c.kind==="pump");
    assert.equal(placed.length,2);
    const instances = cadContents(a).instances.filter(c=>c.equipmentId===pump.id);
    assert.equal(instances.length,2);
    for (const [i,c] of placed.entries()) {
      assert.deepEqual(instances[i].geometry,{kind:"native",hash:c.cadSource.hash,source:c.cadSource.path});
      const branch = a.components.filter(part=>part.line?.pumpId===c.id);
      for (const row of valves) assert.ok(branch.some(v=>v.equipmentId===row.equipmentId && v.line.side===row.section),row.option);
      const joined = a.lineJoints.flatMap(j=>[j.a,j.b]).filter(ref=>ref.componentId===c.id).map(ref=>ref.portId);
      assert.ok(joined.includes("inlet") && joined.includes("outlet"),pump.model);
    }
    if (suffix!=="C") continue;
    const first = placed[0];
    assert.equal(a.crvFlow,undefined);
    const confirmed = model.setCrvInlet(a,first,"port-b",p,[pump],profiles,lines);
    assert.deepEqual(confirmed.crvFlow,{[first.id]:{sourceHash:first.cadSource.hash,inlet:"port-b"}});
    const reversed = confirmed.components.find(c=>c.id===first.id);
    assert.equal(reversed.ports.find(p=>p.id==="inlet").axis[0],1);
    const before = {...a,components:a.components.filter(c=>!c.line).map(c=>c.kind!=="pump" ? c : {...c,ports:c.ports.map(port=>
      port.id==="inlet" ? {...port,id:"port-a"} : port.id==="outlet" ? {...port,id:"port-b"} : port)}),lineJoints:[]};
    const restored = model.recoverInlinePumpModels(before,a);
    assert.ok(restored.components.find(c=>c.id===first.id).ports.some(p=>p.id==="inlet"));
    assert.ok(restored.lineJoints.some(j=>[j.a,j.b].some(ref=>ref.componentId===first.id && ref.portId==="inlet")));
    assert.equal(model.recoverInlinePumpModels(restored,a),restored);
  }
});

test("CDM42 loose flanges seat on collar backs; opposite collars face valves and the real hollow insert separates check and shutoff", async () => {
  const pump = pumps.find(p=>p.model==='CDM42-1-1'); assert.ok(pump);
  const p=station(pump.id,65,65,'flanged');
  // Explicit legacy composition: current selection correctly requires a published
  // insertion, while this regression exercises individually seated loose flanges.
  p.entities['station-spec'].items=p.entities['station-spec'].items.filter(r=>r.option);
  for(const [role,equipmentId,quantity] of [
    ['primary-between-valves-insertion','suction-table:ff-65',3],
    ['primary-between-valves-flanges-collar','воротники-002-r0035',6],
    ['primary-between-valves-flanges-looseFlange','фланцы-006-r0116',6],
  ])p.entities['station-spec'].items.push({position:`04.${p.entities['station-spec'].items.length}`,section:'discharge',assemblyRole:role,equipmentId,name:role,details:'PN16',quantity,unit:'шт.',status:'selected'});
  const data=await realLineCatalog(p), a=build(p,data);
  assert.ok(!model.connectionIssues(a).some(i=>i.message.includes('типы соединения стыка не совпадают')));
  const wp=(c,id)=>model.add(c.position,model.rotate(c.ports.find(p=>p.id===id).point,c.rotation));
  const axis=c=>model.rotate([1,0,0],c.rotation);
  const dot=(x,y)=>x.reduce((s,v,i)=>s+v*y[i],0);
  for (const pump of a.components.filter(c=>c.kind==='pump')) for (const side of ['suction','discharge']) {
    const parts=a.components.filter(c=>c.line?.pumpId===pump.id && c.line.side===side);
    for (const flange of parts.filter(c=>c.line.role.endsWith('-looseFlange'))) {
      const collar=parts.find(c=>c.line.role===flange.line.role.replace('-looseFlange','-collar') && c.line.instance===flange.line.instance);
      assert.ok(collar); vecClose(wp(flange,'left'),wp(collar,'flange-seat')); vecClose(axis(flange),axis(collar));
      assert.ok(a.lineJoints.some(j=>j.a.componentId===collar.id && j.b.componentId===flange.id));
    }
    if (side === 'suction') {
      assert.ok(!parts.some(c=>/primary-(insertion|pump-flange|valve-flange|pump-gasket)/.test(c.line.role)));
      assert.equal(parts.filter(c=>c.line.role==='primary-valve-gaskets').length,0, '017W rubber seats do not need separate valve gaskets');
      continue;
    }
    const pipe=parts.find(c=>c.line.role===(side==='suction'?'primary-insertion':'primary-between-valves-insertion'));
    assert.ok(pipe); assert.equal(pipe.shape.kind,'tube'); close(pipe.shape.lengthMm,110); close(pipe.shape.outerMm,76.1); close(pipe.shape.innerMm,71.1);
    const left=parts.find(c=>c.line.role===(side==='suction'?'primary-pump-flange-collar':'primary-between-valves-flanges-collar') && c.line.instance===0);
    const right=parts.find(c=>c.line.role===(side==='suction'?'primary-valve-flange-collar':'primary-between-valves-flanges-collar') && c.line.instance===(side==='suction'?0:1));
    vecClose(wp(left,'right'),wp(pipe,'left')); vecClose(wp(right,'right'),wp(pipe,'right'));
    close(dot(axis(left),axis(pipe)),1); close(dot(axis(right),axis(pipe)),-1);
    if (side==='discharge') {
      const check=parts.find(c=>c.line.role==='primaryCheckValve'), valve=parts.find(c=>c.line.role==='primaryDischargeValve');
      assert.ok(dot(model.subtract(wp(pipe,'left'),wp(check,'right')),axis(pipe))>0);
      assert.ok(dot(model.subtract(wp(valve,'left'),wp(pipe,'right')),axis(pipe))>0);
    }
  }
  const old=structuredClone(a), auto=old.components.find(c=>c.line?.role.endsWith('-looseFlange'));
  auto.position[2]+=100; auto.line.baseline.position=[...auto.position];
  const manual=old.components.find(c=>c.line?.role.endsWith('-looseFlange') && c.id!==auto.id);
  manual.position[2]+=9;manual.hidden=true;
  const reopened=model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly:old}))).assembly;
  const fixed=model.mergeAssembly(reopened,build(p,data));
  vecClose(fixed.components.find(c=>c.id===auto.id).position,a.components.find(c=>c.id===auto.id).position);
  vecClose(fixed.components.find(c=>c.id===manual.id).position,manual.position);assert.equal(fixed.components.find(c=>c.id===manual.id).hidden,true);
});

test("welded-flange insertion uses 10 mm face offsets and retains the required clearance and pipe wall", async () => {
  const p=station('9',65,65,'flanged');
  p.entities['station-spec'].items=[
    {position:'04.30',section:'discharge',assemblyRole:'primary-between-valves-flanges-weldFlange',equipmentId:'фланцы-002-r0033',name:'Фланец DN65',details:'PN16',quantity:6,unit:'шт.'},
    {position:'04.31',section:'discharge',assemblyRole:'primary-between-valves-insertion',equipmentId:'suction-table:ff-65',name:'Вставка ФФ DN65',details:'PN16',quantity:3,unit:'шт.'},
  ];
  const a=build(p,await realLineCatalog(p));
  const parts=a.components.filter(c=>c.line?.pumpId===a.components.find(c=>c.kind==='pump').id&&c.line.side==='discharge');
  const pipe=parts.find(c=>c.kind==='pipe'); assert.ok(pipe);
  close(pipe.shape.lengthMm,182);close(pipe.shape.outerMm,76);close(pipe.shape.innerMm,69);
  const ends=parts.filter(c=>c.line.role.endsWith('weldFlange'));
  const wp=c=>model.add(c.position,model.rotate(c.ports.find(p=>p.id==='left').point,c.rotation));
  close(Math.hypot(...model.subtract(wp(ends[1]),wp(ends[0]))),202);
});

test("real ECH threaded branches mount the union and nipple before the selected valves on each pump", () => {
  const p = station(), a = build(p), ps = a.components.filter(c => c.kind === "pump");
  assert.equal(ps.length, 3); assert.equal(a.components.filter(c => c.routing).length, 0);
  for (const pump of ps) {
    const inlet = a.components.filter(c => c.line?.pumpId === pump.id && c.line.side === "suction" && !c.line.auxiliary);
    const outlet = a.components.filter(c => c.line?.pumpId === pump.id && c.line.side === "discharge" && !c.line.auxiliary);
    assert.deepEqual(inlet.map(c => c.line.role), ["primary-union", "primary-pump-nipple", "primarySuctionValve"]);
    assert.deepEqual(inlet.map(c => c.equipmentId), ["suction-table:union-valtec-40", "резьбовые-фитинги-001-r0220", "шаровые-краны-001-r0197"]);
    assert.deepEqual(outlet.map(c => c.line.role), ["primary-union", "primary-pump-nipple", "primaryCheckValve", "primary-between-valves-nipple", "primaryDischargeValve"]);
    assert.deepEqual(outlet.map(c => c.equipmentId), ["suction-table:union-valtec-32", "резьбовые-фитинги-001-r0219", "suction-table:check-library-32-pn16", "резьбовые-фитинги-001-r0219", "шаровые-краны-001-r0196"]);
    assert.ok(inlet.some(c => /DN40/.test(c.name))); assert.ok(outlet.some(c => /DN32/.test(c.name)));
    assert.ok([...inlet, ...outlet].every(c => !/затвор|фланец/i.test(c.name)));
  }
  assert.equal(new Set(a.components.map(c => c.id)).size, a.components.length);
  assert.ok(model.connectionIssues(a).some(i => /монтажн|геометри/.test(i.message)));
});

test("a matching saved threaded scene upgrades automatic placeholders when exact CAD arrives", async () => {
  const project = station(), original = build(project);
  const available = build(project, await realLineCatalog(project));
  const valves = original.components.filter(component => component.line?.role === "primarySuctionValve");
  const edited = model.editComponent(original, { id: valves[1].id, patch: { position: [117, 25, 49], hidden: true, locked: true } });
  const saved = model.normalizeEditor(JSON.parse(JSON.stringify({ ...model.emptyEditor(), assembly: model.addManualPipe(edited, "keep-manual") })), false).assembly;
  const updated = model.recoverThreadedLineGeometry(saved, available);
  const exact = updated.components.find(c => c.id === valves[0].id);
  assert.equal(saved.components.find(c => c.id === exact.id).line.fidelity, "missing");
  assert.equal(exact.line.fidelity, "cad");
  assert.equal(exact.shape.kind, "mesh");
  assert.deepEqual(updated.lineJoints, available.lineJoints);
  const manual = updated.components.find(c => c.id === valves[1].id);
  assert.deepEqual(manual.position, [117, 25, 49]);
  assert.equal(manual.hidden, true);
  assert.equal(manual.locked, true);
  assert.ok(updated.components.some(c => c.id === "keep-manual"));
  assert.equal(model.recoverThreadedLineGeometry(updated, available), updated);

  const stale = { ...saved, sourceFingerprint: "prior specification" };
  assert.equal(model.recoverThreadedLineGeometry(stale, available), stale);
  const missingOldMesh = structuredClone(available);
  const represented = available.components.find(c => c.id === valves[2].id);
  const partial = { ...saved, components: saved.components.map(c => c.id === represented.id ? represented : c) };
  missingOldMesh.components.find(c => c.id === represented.id).line.fidelity = "missing";
  assert.equal(model.recoverThreadedLineGeometry(partial, missingOldMesh), partial);

  const nipple = available.components.find(c => c.line?.role === "primary-between-valves-nipple");
  assert.equal(nipple.cadSource.path.split("/").at(-1), "Ниппель Ду32 1 1_4 латунь.SLDPRT");
  const legacyHash = "a".repeat(64);
  for (const fidelity of ["outline", "cad"]) {
    const prior = { ...nipple, line: { ...nipple.line, fidelity }, shape: { ...nipple.shape, modelHash: legacyHash },
      cadSource: fidelity === "cad" ? { path: "legacy.step", hash: legacyHash } : undefined };
    const withPrior = replacement => ({ ...available, components: available.components.map(c => c.id === nipple.id ? replacement : c) });
    const upgraded = model.recoverThreadedLineGeometry(withPrior(prior), available);
    assert.equal(upgraded.components.find(c => c.id === nipple.id).shape.modelHash, nipple.shape.modelHash);
    const locked = withPrior({ ...prior, locked: true });
    assert.equal(model.recoverThreadedLineGeometry(locked, available), locked);
  }
  const ball=available.components.find(c=>c.line?.role==="primarySuctionValve");
  const legacy={...ball,shape:{...ball.shape,modelHash:legacyHash},cadSource:{path:"previous.step",hash:legacyHash}};
  const oldStock={...available,components:available.components.map(c=>c.id===ball.id?legacy:c)};
  const upgradedStock=model.recoverThreadedLineGeometry(oldStock,available);
  assert.equal(upgradedStock.components.find(c=>c.id===ball.id).shape.modelHash,ball.shape.modelHash);
});

test("editor applies an explicit size refresh only after the matching request and keeps it undoable", async () => {
  const toolUrl = new URL("../app/model-editor/tool.tsx", import.meta.url);
  const tool = await readFile(toolUrl, "utf8");
  const requestEffectEnd = tool.indexOf("}, [lineRequest, lineRequestKey");
  const start = tool.indexOf("  useEffect(() => {", requestEffectEnd);
  const end = tool.indexOf("  useEffect(() => {", start + 1);
  assert.ok(requestEffectEnd >= 0 && start > requestEffectEnd && end > start);
  const { apply } = await loadTs(toolUrl, { [toolUrl.href]: `
    import {execute, mergeAssembly, recoverChlftDrawing, recoverLostInsertions, recoverInlinePumpModels, recoverPumpConnections, recoverThreadedLineGeometry, recoverInlineDischargeValvePose, recoverMissingCabinet} from "./model";
    export function apply({current, requestedLineRefresh, lineRecoveryKey, lineRequestKey, generated, lineData, spec}) {
      const {editor} = current, profiles = {}, catalogue = [{}], latest = {current};
      const setHistory = () => {}, useEffect = effect => effect();
      ${tool.slice(start, end)}
      return latest.current;
    }
  ` });
  const p = station(), generated = build(p, await realLineCatalog(p));
  const original = { ...build(p), sourceFingerprint: "older saved composition" };
  const manual = model.addManualPipe(original, "editor-manual");
  const editor = { ...model.emptyEditor(), assembly: manual, camera: { position: [10, 12, 13], target: [0, 0, 0] } };
  const entity = { ...p.entities["station-model"], editor };
  const changed = [];
  const current = { project: p, editor, entity, assembly: manual, currentHistory: model.createHistory(manual), onChange: next => changed.push(next) };
  const pending = { key: "current", fingerprint: generated.sourceFingerprint };
  const run = (key, fingerprint, ready) => apply({ current, requestedLineRefresh: { current: { ...pending, fingerprint } }, lineRecoveryKey: {}, lineRequestKey: key, generated,
    lineData: ready ? {} : undefined, spec: p.entities["station-spec"] });
  assert.equal(run("current", pending.fingerprint, false), current);
  assert.equal(run("obsolete response", pending.fingerprint, true), current);
  assert.equal(run("current", "obsolete specification", true), current);
  assert.deepEqual(changed, []);
  const refreshed = run("current", pending.fingerprint, true);
  assert.deepEqual(changed, [refreshed.entity]);
  assert.equal(model.undo(refreshed.currentHistory).present, manual);
  assert.equal(refreshed.editor.camera, editor.camera);
  assert.ok(refreshed.assembly.components.some(component => component.id === "editor-manual"));
  assert.ok(refreshed.assembly.components.some(component => component.line?.role === "primary-union" && component.shape?.kind === "mesh"));
});

test("flanged pump without a selected flange-to-thread insertion stops both branches at the missing fitting", async () => {
  let p = station("1604", 40, 40, "flanged");
  Object.assign(p.entities["station-dn"], { connectionType: "threaded", suctionValveType: "ball", dischargeValveType: "ball" });
  p = refresh(synchronizeCollectors(p), db, true);
  const a = build(p, await realLineCatalog(p)), ps = a.components.filter(c => c.kind === "pump");
  assert.equal(ps.length, 3);
  for (const pump of ps) {
    const chain = side => a.components.filter(c => c.line?.pumpId === pump.id && c.line.side === side && !c.line.auxiliary && !/gasket|adapter-flange/.test(c.line.role));
    for (const side of ["suction", "discharge"]) {
      assert.deepEqual(chain(side).map(c => c.equipmentId), [undefined]);
      const [adapter] = chain(side);
      assert.equal(adapter.line.role, "primary-adapter");
      assert.ok(adapter.line.issues.some(issue => issue.includes("Сборка ветви остановлена")));
    }
  }
  assert.ok(!model.connectionIssues(a).some(i=>/типы соединения стыка не совпадают|резьбы стыка несовместимы/.test(i.message)));
});

test("a threaded pump with flanged valves keeps the requested orientation until a real insertion is selected", async () => {
  let p = station();
  Object.assign(p.entities["station-dn"], { connectionType: "flanged", suctionValveType: "butterfly", dischargeValveType: "butterfly" });
  p = refresh(synchronizeCollectors(p), db, true);
  const a = build(p, await realLineCatalog(p));
  const adapters = a.components.filter(c => c.line?.role === "primary-adapter");
  assert.equal(adapters.length, 6);
  for (const adapter of adapters) {
    assert.equal(adapter.equipmentId, undefined);
    assert.ok(adapter.line.issues.some(issue => issue.includes("Сборка ветви остановлена")));
    const row = p.entities["station-spec"].items.find(item => item.section === adapter.line.side && item.assemblyRole === adapter.line.role);
    assert.equal(row.insertionRequirement.from.connection, "threaded");
    assert.ok(["flanged","collar"].includes(row.insertionRequirement.to.connection));
  }
});

test("ECH threaded discharge follows +Z, suction stays horizontal, and explicit CAD axes keep priority",async()=>{
  const p=station(),data=await realLineCatalog(p),a=build(p,data);
  for(const pump of a.components.filter(c=>c.kind==="pump"))for(const side of ["suction","discharge"]){
    const axis=side==="discharge"?[0,0,1]:[-1,0,0];
    const nozzle = pump.ports.find(p => p.id === (side === "discharge" ? "outlet" : "inlet"));
    vecClose(nozzle.axis, axis);
    const depth = side === "discharge" ? 25 : 30;
    assert.equal(nozzle.threadDepthMm, depth);
    assert.equal(nozzle.gender, "female");
    const joint = a.lineJoints.find(j => j.a.componentId === pump.id && j.a.portId === nozzle.id);
    assert.equal(joint.overlap, depth);
    assert.equal(joint.provisional, true);
    vecClose(model.subtract(model.portPoint(a, joint.b), model.portPoint(a, joint.a)), axis.map(n => -n * depth));
    for(const c of a.components.filter(c=>c.line?.pumpId===pump.id&&c.line.side===side&&!c.line.auxiliary)){
      const first=c.ports.find(p=>p.id===c.line.ports[0]),last=c.ports.find(p=>p.id===c.line.ports[1]);
      vecClose(model.rotate(last.axis,c.rotation),axis);
      const from=model.worldPoint(c,first.point),to=model.worldPoint(c,last.point);
      close(model.subtract(to,from).reduce((s,v,i)=>s+v*axis[i],0),c.line.length??0);
    }
  }
  const pr=structuredClone(profiles),id=p.entities["system-input"].selectedPumpId;
  pr.profiles[id].ports.find(p=>p.id==="outlet").axis=[1,0,0];
  const explicit=build(p,data,pr);
  for (const pump of explicit.components.filter(c => c.kind === "pump")) {
    const outlet = pump.ports.find(port => port.id === "outlet");
    vecClose(outlet.axis, [1, 0, 0]);
    assert.equal(outlet.threadDepthMm, undefined);
  }
  const override = structuredClone(p);
  Object.assign(override.entities["station-dn"].pumpSuctionPort, { dn: 32 });
  Object.assign(override.entities["station-dn"].pumpDischargePort, { connection: "flanged" });
  for (const pump of build(override, data).components.filter(c => c.kind === "pump")) {
    assert.equal(pump.ports.find(port => port.id === "inlet").dn, 32);
    assert.equal(pump.ports.find(port => port.id === "outlet").connection, "flanged");
    assert.ok(pump.ports.every(port => [port.thread, port.plane, port.gender, port.threadDepthMm].every(value => value === undefined)));
  }
  for (const [role, count, genders] of [
    ["primary-union", 6, ["male", "female"]],
    ["primary-pump-nipple", 6, ["male", "male"]],
    ["primaryCheckValve", 3, ["female", "female"]],
  ]) {
    const parts = a.components.filter(c => c.line?.role === role);
    assert.equal(parts.length, count);
    for (const part of parts) {
      assert.deepEqual(part.ports.map(port => port.connection), ["threaded", "threaded"]);
      assert.deepEqual(part.ports.map(port => port.gender), genders);
    }
  }
  assert.ok(!model.connectionIssues(a).some(i=>/соединение нарушено|типы соединения стыка не совпадают|резьбы стыка несовместимы/.test(i.message)));
});

test("real DN25 fittings use measured shoulders at the valve joints and flag the unresolved union bore", async () => {
  const p = station("nu-8276ee534778dc49", 25, 25);
  const a = build(p, await realLineCatalog(p));
  for (const pump of a.components.filter(c => c.kind === "pump")) {
    const joints = side => a.components.filter(c => c.line?.pumpId === pump.id && c.line.side === side && !c.line.auxiliary)
      .map(c => a.lineJoints.find(j => j.b.componentId === c.id));
    const suction = joints("suction"), discharge = joints("discharge");
    assert.deepEqual(suction.map(j => j.overlap), [27, 0, 14]);
    assert.deepEqual(discharge.map(j => j.overlap), [20.37, 0, 12, 12, 14]);
    assert.ok([...suction, ...discharge].every(j => j.provisional));
  }
  assert.ok(!model.connectionIssues(a).some(i => /соединение нарушено|резьбы стыка несовместимы/.test(i.message)));
});

test("ECH DN40/32 rebuilds nipple, valve and collector seating in the model and its SolidWorks manifest", async () => {
  let project = station();
  for (const side of ["suction", "discharge"]) {
    const card = project.entities["station-collectors"][side];
    card.overrides.dn = 80;
    card.overrides.material = "st20";
  }
  project = synchronizeCollectors(project);
  for (const side of ["suction", "discharge"]) {
    const card = project.entities["station-collectors"][side];
    card.calculation = calculateCollector(card.configuration, db.collectorCatalog);
    card.calculationSourceFingerprint = card.sourceFingerprint;
  }
  project = synchronizeCollectors(project);

  const data = await realLineCatalog(project);
  const flushData = structuredClone(data);
  for (const geometry of Object.values(flushData.items)) {
    for (const port of geometry.ports) delete port.threadDepthMm;
  }
  const before = build(project, flushData);
  const generated = build(project, data);
  const reopened = model.normalizeEditor(JSON.parse(JSON.stringify({ ...model.emptyEditor(), assembly: before }))).assembly;
  const assembly = model.recoverThreadedLineGeometry(reopened, generated);
  assert.deepEqual(assembly.lineJoints, generated.lineJoints);
  assert.equal(model.recoverThreadedLineGeometry(assembly, generated), assembly);

  for (const pump of assembly.components.filter(part => part.kind === "pump")) {
    for (const side of ["suction", "discharge"]) {
      const chain = assembly.components.filter(part => part.line?.pumpId === pump.id && part.line.side === side && !part.line.auxiliary);
      const collector = assembly.components.find(part => part.id === `collector-${side}`);
      assert.ok(collector.collector.template.main);
      const joints = [...chain.map(part => assembly.lineJoints.find(joint => joint.b.componentId === part.id)),
        assembly.lineJoints.find(joint => joint.b.componentId === collector.id && joint.b.portId === pump.id)];
      assert.deepEqual(joints.map(joint => joint.overlap), side === "suction" ? [30, 0, 15, 15] : [25, 0, 12, 12, 15, 13]);
      for (const joint of joints) {
        const axis = model.portAxis(assembly, joint.a);
        vecClose(model.portPoint(assembly, joint.b), model.portPoint(assembly, joint.a).map((v, i) => v - axis[i] * joint.overlap));
      }
      const span = model.distance(model.portPoint(assembly, joints[0].a), model.portPoint(assembly, joints.at(-1).b));
      close(span, chain.reduce((sum, part) => sum + part.line.length, 0) - joints.reduce((sum, joint) => sum + joint.overlap, 0));
    }
  }
  assert.ok(!model.connectionIssues(assembly).some(issue => /соединение нарушено|резьбы стыка несовместимы/.test(issue.message)));
  const locked = before.components.find(part => part.line?.role === "primaryDischargeValve");
  const position = model.add(locked.position, [0, 0, 10]);
  const edited = model.editComponent(before, { id: locked.id, patch: { locked: true, position } });
  const updated = model.recoverThreadedLineGeometry(edited, generated);
  assert.deepEqual(updated.components.find(part => part.id === locked.id).position, position);

  const { cadContents } = await loadTs(new URL("../app/cad-export.ts", import.meta.url));
  const { instances } = cadContents(assembly, project.entities["station-spec"].items);
  for (const role of ["primary-between-valves-nipple", "primaryCheckValve", "primarySuctionValve", "primaryDischargeValve"]) {
    const component = assembly.components.find(part => part.line?.role === role);
    const exported = instances.find(part => part.componentId === component.id);
    assert.deepEqual(exported.geometry, { kind: "native", hash: component.cadSource.hash, source: component.cadSource.path });
    vecClose(exported.transform.slice(9, 12).map(value => value * 1000), model.worldPoint(component, component.shape.modelPosition));
  }
});

test("threaded chains subtract only compatible measured overlap, including at the collector", () => {
  const p = station(), base = model.buildAssembly(p, pumps, profiles);
  const data = { ...empty, items: {} };
  const threads = { suction: "G1½", discharge: "G1¼" };
  const threadPort = (thread, gender, threadDepthMm) => ({ connection: "threaded", plane: "thread-reference", thread, gender, threadDepthMm, provisional: false });
  for (const c of base.components) {
    if (c.kind === "pump") c.ports = c.ports.map(port => ({ ...port, ...(port.id === "inlet" ? threadPort("G 1 1/2", "female", 16) : threadPort(threads.discharge, "female", 16)) }));
    if (c.kind === "collector") c.ports = c.ports.map(port => ({ ...port, ...threadPort(threads[c.id.slice("collector-".length)], "male", 8) }));
  }
  for (const row of p.entities["station-spec"].items) {
    const role = row.assemblyRole ?? row.option;
    const thread = threads[row.section];
    if (!thread || !row.equipmentId || !/(?:-union|-nipple|Valve)$/.test(role ?? "")) continue;
    const ports = role.endsWith("-union") ? [["male", 14], ["female", 12]]
      : role.endsWith("-nipple") ? [["male", 10], ["male", 10]]
      : role.endsWith("CheckValve") ? [["female", 13], ["female", 11]] : [["female", 9], ["female", 9]];
    data.items[row.equipmentId] = { equipmentId: row.equipmentId, source: "Контрольные измерения", revision: "1", length: 50, fidelity: "parametric", issues: [],
      ports: ports.map(([gender, depth], i) => ({ ...threadPort(thread, gender, depth), id: i ? "right" : "left", point: [i * 50, 0, 0], axis: [i ? 1 : -1, 0, 0] })) };
  }
  const a = addLineAssemblies(base, p, profiles, data);
  for (const pump of a.components.filter(c => c.kind === "pump")) for (const side of ["suction", "discharge"]) {
    const chain = a.components.filter(c => c.line?.pumpId === pump.id && c.line.side === side && !c.line.auxiliary);
    const joints = [...chain.map(c => a.lineJoints.find(j => j.b.componentId === c.id)), a.lineJoints.find(j => j.id === `line-end-collector-${side}-${pump.id}`)];
    assert.deepEqual(joints.map(j => j.overlap), side === "suction" ? [14, 10, 9, 8] : [14, 10, 10, 10, 9, 8]);
    for (const j of joints) {
      assert.equal(j.kind, "thread");
      assert.equal(j.provisional, false);
      const axis = model.portAxis(a, j.a);
      vecClose(model.subtract(model.portPoint(a, j.b), model.portPoint(a, j.a)), axis.map(n => -n * j.overlap));
    }
    const start = joints[0].a, end = joints.at(-1).b;
    close(model.distance(model.portPoint(a, start), model.portPoint(a, end)), chain.reduce((sum, c) => sum + c.line.length, 0) - joints.reduce((sum, j) => sum + j.overlap, 0));
  }
  assert.ok(!model.connectionIssues(a).some(i => /соединение нарушено|резьбы стыка несовместимы/.test(i.message)));
  const reopened = model.normalizeEditor(JSON.parse(JSON.stringify({ ...model.emptyEditor(), assembly: a }))).assembly;
  assert.deepEqual(reopened.lineJoints, a.lineJoints);
  const joint = reopened.lineJoints.find(j => j.a.componentId.startsWith("pump-") && j.a.portId === "inlet");
  const moving = reopened.components.find(c => c.id === joint.b.componentId);
  assert.equal(moving.ports[0].threadDepthMm, 14);
  const axis = model.portAxis(reopened, joint.a);
  for (const shift of [axis.map(n => n * joint.overlap * 2), model.add(axis.map(n => n * joint.overlap), [0, joint.overlap, 0])]) {
    const moved = model.editComponent(reopened, { id: moving.id, patch: { position: model.add(moving.position, shift) } });
    assert.ok(model.connectionIssues(moved).some(i => i.id === joint.a.componentId && /отклонение от осевой посадки/.test(i.message)));
  }
  const pump = base.components.find(c => c.kind === "pump");
  delete pump.ports.find(port => port.id === "inlet").threadDepthMm;
  pump.ports.find(port => port.id === "outlet").thread = "R1 1/4";
  const withoutDepth = addLineAssemblies(base, p, profiles, data);
  const provisional = withoutDepth.lineJoints.filter(j => j.a.componentId === pump.id);
  assert.deepEqual(provisional.map(j => [j.kind, j.overlap, j.provisional]), [["thread", 0, true], ["thread", 0, true]]);
  const outlet = pump.ports.find(port => port.id === "outlet");
  Object.assign(outlet, { thread: threads.discharge, provisional: true });
  const nominal = addLineAssemblies(base, p, profiles, data).lineJoints.find(j => j.a.componentId === pump.id && j.a.portId === "outlet");
  assert.equal(nominal.overlap, 14);
  assert.equal(nominal.provisional, true);
});

test("canonical ECH10-30 restores both measured ports and attaches new branches to a saved manual pump pose", () => {
  const id = "HM:AQUASTRONG:ECH:8f1d5c686e498a55:ECH10-30", legacyId = "nu-b1879e1e3807d907";
  const p = station(), pump = { ...pumps.find(row => row.id === legacyId), id, execution: "ECH10-30" };
  p.entities["system-input"].selectedPumpId = id;
  for (const field of ["pumpSuctionPort", "pumpDischargePort"]) p.entities["station-dn"][field].pumpId = id;

  const generated = model.buildAssembly(p, [pump], { version: 1, profiles: {} }, empty);
  const placed = generated.components.filter(component => component.kind === "pump");
  assert.equal(placed.length, 3);
  for (const component of placed) {
    assert.equal(component.cadSource.hash, profiles.profiles[legacyId].sourceHash);
    assert.deepEqual(component.ports.map(({ id, point, axis, dn, provisional }) => ({ id, point, axis, dn, provisional })), [
      { id: "inlet", point: [0, 0, 0], axis: [-1, 0, 0], dn: 40, provisional: true },
      { id: "outlet", point: [154.5, 0, 110], axis: [0, 0, 1], dn: 32, provisional: true },
    ]);
  }
  const unreviewed = { ...placed[0], position: [100, 200, 300], rotation: [10, 0, 30],
    ports: [{ ...placed[0].ports[0], id: "port-a" }] };
  const merged = model.mergeAssembly({ ...generated, components: [unreviewed] }, generated);
  const updated = merged.components.find(component => component.id === unreviewed.id);
  assert.deepEqual([updated.position, updated.rotation], [unreviewed.position, unreviewed.rotation]);
  const joints = merged.lineJoints.filter(joint => joint.a.componentId === updated.id);
  assert.deepEqual(joints.map(joint => joint.a.portId), ["inlet", "outlet"]);
  for (const joint of joints) {
    vecClose(model.portPoint(merged, joint.a), model.portPoint(merged, joint.b));
    vecClose(model.portAxis(merged, joint.a), model.portAxis(merged, joint.b).map(value => -value));
  }
});

test("flanged parts, individual gaskets and fastener quantities match the real aggregated specification", () => {
  const p = station("9", 80, 80, "flanged"), a = build(p);
  for (const row of p.entities["station-spec"].items.filter(r => r.assemblyRole?.startsWith("primary-") && !/flax|error/.test(r.assemblyRole))) {
    const parts = a.components.filter(c => c.line?.role === row.assemblyRole && c.line.side === row.section);
    assert.equal(parts.reduce((s,c) => s+c.line.quantity, 0), row.quantity, row.assemblyRole);
  }
  for (const side of ["suction", "discharge"]) {
    const c = a.components.find(c => c.id === `collector-${side}`);
    vecClose(model.rotate([1,0,0], c.rotation), [0,1,0]);
  }
});

test("vibration toggle replaces the assembly without stale untouched compensators", () => {
  let p = station("9", 80, 80, "flanged"); const before = build(p);
  p.entities["station-settings"].vibrationCompensators = true; p = refresh(synchronizeCollectors(p), db, true);
  const withVibration = model.mergeAssembly(before, build(p));
  assert.equal(withVibration.components.filter(c => c.line?.role === "primary-vibration-compensator").length, 6);
  for (const pump of withVibration.components.filter(c => c.kind === "pump")) {
    const chain = withVibration.components.filter(c => c.line?.pumpId === pump.id && c.line.side === "discharge");
    assert.ok(chain.findIndex(c => /vibration-compensator/.test(c.line.role)) < chain.findIndex(c => /after-vibration-insertion$/.test(c.line.role)));
    assert.equal(chain.filter(c => c.line.role === "primary-between-valves-insertion").length, 1);
  }
  p.entities["station-settings"].vibrationCompensators = false; p = refresh(synchronizeCollectors(p), db, true);
  assert.ok(!model.mergeAssembly(withVibration, build(p)).components.some(c => c.line?.role.includes("vibration")));
});

test("both physical collectors survive vibration and insertion changes and move to the new branch endpoints",async()=>{
  let p=station("371",100,100,"flanged");
  for(const side of ["suction","discharge"])p.entities["station-collectors"][side].overrides.dn=200;
  p=synchronizeCollectors(p);
  for(const side of ["suction","discharge"]){const c=p.entities["station-collectors"][side];c.calculation=calculateCollector(c.configuration,db.collectorCatalog);c.calculationSourceFingerprint=c.sourceFingerprint;}
  p=synchronizeCollectors(p);let assembly=build(p,await realLineCatalog(p));
  const starting=structuredClone(assembly),lengths=Object.fromEntries(["suction","discharge"].map(side=>[side,assembly.components.find(c=>c.id===`collector-${side}`).collector.template.main.lengthMm]));
  const savedCalculations=JSON.stringify([p.entities["station-collectors"].suction.calculation,p.entities["station-collectors"].discharge.calculation]);
  for(const enabled of [true,false,true]){
    p.entities["station-model"].editor={...model.emptyEditor(),assembly};p.entities["station-settings"].vibrationCompensators=enabled;
    if(enabled)p.entities["station-dn"].insertionDesigns={"suction:primary-after-vibration-insertion":{totalLengthMm:186},"discharge:primary-after-vibration-insertion":{totalLengthMm:186}};
    else delete p.entities["station-dn"].insertionDesigns;
    p=refresh(synchronizeCollectors(p),db,true);assembly=model.mergeAssembly(assembly,build(p,await realLineCatalog(p)));
    assert.equal(JSON.stringify([p.entities["station-collectors"].suction.calculation,p.entities["station-collectors"].discharge.calculation]),savedCalculations);
    assert.equal(assembly.components.filter(c=>c.line?.role==="primary-vibration-compensator").length,enabled?6:0);
    for(const side of ["suction","discharge"]){
      const c=assembly.components.find(c=>c.id===`collector-${side}`);assert.ok(c.collector.template.main);assert.equal(c.collector.template.main.lengthMm,lengths[side]);assert.equal(c.collector.template.branches.filter(b=>b.role==="branch").length,3);assert.notEqual(p.entities["station-collectors"][side].status,"stale");
      const ends=assembly.lineJoints.filter(j=>j.b.componentId===c.id);assert.equal(ends.length,3);for(const end of ends)vecClose(model.portPoint(assembly,end.a),model.portPoint(assembly,end.b));
      if(enabled)assert.ok(Math.abs(c.position[0]-starting.components.find(old=>old.id===c.id).position[0])>100,"collector must move with the added mounting lengths");
    }
  }
});

test("a real selected reducer mounts its small end towards the pump without stretching the CAD", async () => {
  let p = station("9",80,80,"flanged");
  p.entities["station-dn"].pumpSuctionPort.dn = 65;
  p.entities["station-dn"].pumpDischargePort.dn = 65;
  p = refresh(synchronizeCollectors(p),db,true);
  const rows = p.entities["station-spec"].items.filter(r=>r.assemblyRole?.endsWith("-reducer"));
  assert.equal(rows.length,2);
  const source = await json("../public/component-insert-source.json"), catalog = makeInsertCatalog(source);
  const {insertionGeometryContext} = await loadTs(new URL("../app/component-insert-3d-server.ts",import.meta.url), { [new URL("../app/auth-server.ts",import.meta.url).href]: 'export const sha256=async()=>"a".repeat(64);' });
  const context = insertionGeometryContext(source,catalog), data = {...empty,items:{}};
  for (const row of rows) {
    const item = source.items.find(i=>i.id===row.equipmentId); assert.ok(item);
    data.items[item.id] = lineGeometry(item,catalog,context);
  }
  const a=build(p,data), reducers=a.components.filter(c=>c.line?.role.endsWith("-reducer"));
  assert.equal(reducers.length,6);
  for (const c of reducers) {
    assert.equal(c.ports.find(p=>p.id===c.line.ports[0]).dn,65);
    assert.equal(c.ports.find(p=>p.id===c.line.ports[1]).dn,80);
    assert.equal(c.line.length,data.items[c.equipmentId].length);
  }
});

test("rejected raw reducer lengths do not reappear in the 3D line", async () => {
  const source = await json("../public/component-insert-source.json");
  const catalog = makeInsertCatalog(source);
  function geometryWithRawLength(id, expectedCatalogLength) {
    const item = source.items.find(item => item.id === id);
    assert.equal(catalog.parts.find(part => part.id === id).lengthMm, expectedCatalogLength);
    const raw = { ...item, fields: [...item.fields, { column: "CALC_INSERT_LENGTH_MM", headerPath: ["Длина, мм"], value: 1 }] };
    return lineGeometry(raw, catalog, { catalog, flanges: {}, models: {} });
  }
  const adopted = geometryWithRawLength("переходы-001-r0075", 100);
  assert.equal(adopted.length, 100);
  assert.equal(adopted.shape.kind, "reducer-outline");
  assert.equal(adopted.shape.lengthMm, 100);

  const unconfirmed = geometryWithRawLength("переходы-003-r0278", null);
  assert.equal(unconfirmed.length, null);
  assert.equal(unconfirmed.shape, undefined);
  assert.ok(unconfirmed.ports.every(port => port.provisional));
});

test("catalog eccentric reducers stay flat on top when the small end faces horizontal pump ports", async () => {
  const f = await json("./fixtures/insertion-3d.json");
  const part = f.catalog.parts.find(p => p.geometry === "eccentric"), item = f.source.items.find(i => i.id === part.id);
  assert.ok(item);
  const g = lineGeometry(item, f.catalog, {catalog:f.catalog,flanges:{},models:{}}), s = g.shape;
  assert.equal(s.kind,"reducer-outline");
  close(s.offset[2]+s.smallOuterMm/2,s.outerMm/2);
  vecClose(g.ports[1].point,[g.length,0,s.offset[2]]);
  for (const axis of [[-1,0,0],[1,0,0],[0,-1,0],[0,1,0]]) {
    const rotation = mountingRotation([-1,0,0],axis,[0,0,1]);
    const largeTop = model.rotate([0,0,s.outerMm/2],rotation);
    const smallTop = model.rotate([g.length,0,s.offset[2]+s.smallOuterMm/2],rotation);
    close(largeTop[2],smallTop[2]);
    assert.ok(model.rotate([g.length,0,s.offset[2]-s.smallOuterMm/2],rotation)[2] > model.rotate([0,0,-s.outerMm/2],rotation)[2]);
  }
});

test("known mounting planes form a dimension chain; movement breaks the joint and undo restores it", () => {
  const p = station(), row = p.entities["station-spec"].items.find(r => r.option === "primaryDischargeValve");
  const descriptor = { equipmentId: row.equipmentId, source: "Контрольная геометрия монтажных плоскостей", revision: "1", length: 123, fidelity: "parametric", issues: [], shape: { kind: "tube", outerMm: 42.4, innerMm: 36.4, lengthMm: 123 }, ports: [{ id: "left", point: [0,0,0], axis: [-1,0,0], provisional: false }, { id: "right", point: [123,0,0], axis: [1,0,0], provisional: false }] };
  const a = build(p, { ...empty, items: { [row.equipmentId]: descriptor } });
  const valve = a.components.find(c => c.line?.role === row.option);
  close(model.distance(model.worldPoint(valve, valve.ports[0].point), model.worldPoint(valve, valve.ports[1].point)),123);
  const moved = model.editComponent(a, { id: valve.id, patch: { position: model.add(valve.position,[100,0,0]), rotation: [0,0,31] } });
  assert.ok(model.connectionIssues(moved).some(i => /соединение нарушено/.test(i.message)));
  const h = model.execute(model.createHistory(a), moved); assert.deepEqual(model.undo(h).present,a); assert.deepEqual(model.redo(model.undo(h)).present,moved);
  const updated = model.mergeAssembly(moved, build(p, { ...empty, items: { [row.equipmentId]: { ...descriptor, length: 150 } } }));
  const same = updated.components.find(c => c.id === valve.id); assert.deepEqual(same.position, moved.components.find(c => c.id === valve.id).position);
  const loaded = model.normalizeEditor(JSON.parse(JSON.stringify({ ...model.emptyEditor(), assembly: updated }))).assembly;
  assert.deepEqual(loaded.lineJoints, updated.lineJoints); assert.deepEqual(loaded.components.find(c => c.id === valve.id).line, same.line);
});

test("frame-to-frame mounting handles horizontal, vertical and oblique ports without losing roll", () => {
  for (const axis of [[1,0,0],[-1,0,0],[0,0,1],[0,1,0],[Math.SQRT1_2,0,Math.SQRT1_2]]) {
    const r = mountingRotation([1,0,0],axis); vecClose(model.rotate([1,0,0],r),axis);
  }
});

test("gasket CAD is matched by execution, catalogue identity, thickness and required PN; no ring invented for missing sizes", async () => {
  const src = await json("../public/component-insert-source.json"), cat = makeInsertCatalog(src), context = { catalog: cat, flanges: {}, models: {} };
  const item = binding.items.find(r => r.catalogId === "прокладки" && r.fields.some(f => f.headerPath.at(-1) === "DN" && f.value === 65));
  const g = lineGeometry(item, cat, context);
  assert.ok(g.gasketModels.some(m => m.pn === 25)); assert.equal(g.shape, undefined); assert.equal(g.length,2);
  const p = station("9",65,65,"flanged"); p.entities["station-spec"].items = [{ position:"03.30", section:"suction", assemblyRole:"primary-pump-gasket", equipmentId:item.id, name:"Прокладка", details:"DN65 · соединение PN25", quantity:3, unit:"шт.", price:1, status:"selected" }];
  const a = build(p, { ...empty, items: { [item.id]:g } });
  const parts = a.components.filter(c => c.line); assert.equal(parts.length,3); assert.ok(parts.every(c => c.shape.kind === "mesh" && c.line.length === 2));
  const bad = structuredClone(item); bad.fields.find(f => f.headerPath.at(-1) === "Толщина, мм").value = 3;
  assert.equal(lineGeometry(bad,cat,context).gasketModels.length,0);
  p.entities["station-spec"].items[0].details = "DN65 · соединение PN16";
  assert.ok(build(p,{...empty,items:{[item.id]:g}}).components.filter(c => c.line).every(c => c.shape === undefined));
  const a25 = binding.items.find(row => row.id === "прокладки-001-r0006");
  const models = lineGeometry(a25,cat,context).gasketModels;
  assert.deepEqual(models.map(m => m.pn).sort((a,b)=>a-b),[10,16,25,40]);
  assert.equal(new Set(models.map(m=>m.shape.modelHash)).size,1);
  assert.match(models.find(m=>m.pn===16).source,/15180-86, таблица 3/);
  const restricted = structuredClone(a25);
  restricted.fields.find(f=>f.headerPath.at(-1)==="Совместимые PN").value="10/25";
  assert.deepEqual(lineGeometry(restricted,cat,context).gasketModels.map(m=>m.pn),[10,25]);
});

test("pipe wall geometry has an open bore and actual annular end faces", async () => {
  const url = new URL("../app/model-editor/insertion-renderer.ts", import.meta.url);
  const renderer = await loadTs(url, { [url.href]: (await readFile(url,"utf8")).replace('from "three"', `from ${JSON.stringify(import.meta.resolve("three"))}`) });
  const THREE = await import("three");
  const geometry = renderer.ringGeometry({ kind:"tube", outerMm:114.3, innerMm:108.3, lengthMm:137 });
  geometry.computeBoundingBox(); close(geometry.boundingBox.max.x,137); close(geometry.boundingBox.min.x,0);
  const mesh = new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({side:THREE.DoubleSide})); mesh.updateMatrixWorld(true);
  assert.equal(new THREE.Raycaster(new THREE.Vector3(-10,0,0),new THREE.Vector3(1,0,0)).intersectObject(mesh).length,0);
  assert.ok(new THREE.Raycaster(new THREE.Vector3(-10,55,0),new THREE.Vector3(1,0,0)).intersectObject(mesh).length > 0);
  geometry.dispose();mesh.material.dispose();
});

test("DENDOR valves use reviewed meshes by series, DN and drive, preserving CAD length discrepancies", async () => {
  const p=station("9",65,65,"flanged"), source=await json("../public/component-insert-source.json"), catalog=makeInsertCatalog(source);
  const data={...empty,items:{}};
  for (const row of p.entities["station-spec"].items.filter(r=>/Valve$/.test(r.option??""))) {
    const item=binding.items.find(i=>i.id===row.equipmentId); assert.ok(item);
    data.items[item.id]=lineGeometry(item,catalog,{catalog,flanges:{},models:{}});
  }
  const a=build(p,data), valves=a.components.filter(c=>/SuctionValve$|DischargeValve$/.test(c.line?.role??""));
  assert.equal(valves.length,6); assert.ok(valves.every(c=>c.shape?.kind==="mesh"));
  assert.ok(valves.every(c=>c.line.length===46 && c.shape.meshUrl.includes("33eb90ce")));
  assert.ok(valves.every(c=>c.line.issues.some(i=>i.includes("каталог 45 мм"))));
  const checks=a.components.filter(c=>/CheckValve$/.test(c.line?.role??""));
  assert.equal(checks.length,3);
  assert.ok(checks.every(c=>c.shape?.kind==="mesh" && c.cadSource?.path.endsWith("Клапан обратный 010С DN65.SLDPRT")));
  for (const row of p.entities["station-spec"].items.filter(r=>/Valve$/.test(r.option??""))) row.details=row.details.replace("PN16","PN25");
  assert.ok(build(p,data).components.filter(c=>/Valve$/.test(c.line?.role??"")).every(c=>!c.shape));
});

test("editing a parametric branch pipe rebuilds its bore and ports and survives merge and reopen", () => {
  const p=station(), row=p.entities["station-spec"].items.find(r=>r.assemblyRole==="primary-between-valves-nipple");
  const g={equipmentId:row.equipmentId,kind:"pipe",source:"Контрольная труба с подтверждёнными размерами",revision:"1",length:137,wall:3,shape:{kind:"tube",lengthMm:137,outerMm:114.3,innerMm:108.3},ports:[{id:"left",point:[0,0,0],axis:[-1,0,0]},{id:"right",point:[137,0,0],axis:[1,0,0]}],fidelity:"parametric",issues:[]};
  const data={...empty,items:{[row.equipmentId]:g}}, a=build(p,data), c=a.components.find(c=>c.kind==="pipe");
  const edited=model.editComponent(a,{id:c.id,patch:{parameters:{...c.parameters,length:211,diameter:108,wallThickness:4}}});
  const saved=model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly:edited}))).assembly;
  const merged=model.mergeAssembly(saved,build(p,data)), pipe=merged.components.find(v=>v.id===c.id);
  assert.equal(pipe.shape.lengthMm,211); assert.equal(pipe.shape.innerMm,100); assert.equal(pipe.parameters.wallThickness,4);
  vecClose(pipe.ports.find(p=>p.id==="right").point,[211,0,0]); close(model.routeLength(merged,pipe),211);
  assert.equal(pipe.line.manualGeometry,true);
  const invalid=model.editComponent(merged,{id:c.id,patch:{parameters:{...pipe.parameters,wallThickness:55}}});
  assert.equal(invalid.components.find(v=>v.id===c.id).shape.innerMm,100);
});

test("reopening preserves manual visibility, fixation, opacity, port metadata and identity", () => {
  const p = station(), a = build(p), c = a.components.find(c => c.line);
  const edited = model.editComponent(a,{id:c.id,patch:{position:[120,220,330],rotation:[10,20,30],hidden:true,opacity:.3,locked:true}});
  p.entities["station-model"].editor = {...model.emptyEditor(),assembly:edited,selectedId:c.id};
  const loaded = parseProjectConfig(JSON.parse(JSON.stringify(p))).entities["station-model"].editor.assembly;
  const merged = model.mergeAssembly(loaded,build(p)); const restored = merged.components.find(v => v.id === c.id);
  assert.deepEqual(restored.position,[120,220,330]);assert.deepEqual(restored.rotation,[10,20,30]);assert.equal(restored.hidden,true);assert.equal(restored.locked,true);assert.equal(restored.opacity,.3);
  assert.equal(new Set(merged.components.map(v => v.id)).size,merged.components.length);
});

test("collector follows a new automatic position, but manual dimensions and locked poses survive updates", () => {
  const p = station(), a = build(p), id = "collector-suction", c = a.components.find(c => c.id === id);
  const next = structuredClone(a), changed = next.components.find(c => c.id === id);
  changed.position[0] -= 250; changed.autoPose.position = [...changed.position]; changed.parameters.length += 200;
  changed.autoPose.parametersKey = JSON.stringify(changed.parameters);
  assert.deepEqual(model.mergeAssembly(a,next).components.find(c=>c.id===id).position,changed.position);
  const edited = model.editComponent(a,{id,patch:{parameters:{...c.parameters,length:1234,diameter:114.3,wallThickness:3}}});
  const saved = model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly:edited}))).assembly;
  const kept = model.mergeAssembly(saved,next).components.find(c=>c.id===id);
  assert.equal(kept.parameters.length,1234); assert.equal(kept.parameters.wallThickness,3); assert.deepEqual(kept.position,c.position);
  const locked = model.editComponent(a,{id,patch:{locked:true}});
  assert.deepEqual(model.mergeAssembly(locked,next).components.find(c=>c.id===id).position,c.position);
});

test("active second circuit builds its own branches and reserves, without multiplying common rows", () => {
  let p = station();
  p.entities["station-settings"].stationType = "combined";
  Object.assign(p.entities["system-input-2"], { selectedPumpId: "90", calculated: true, flowRate: 4, head: 30, staticHead: 0, workingPumpCount: 1, reservePumpCount: 1 });
  Object.assign(p.entities["station-dn"], { secondarySuctionValveDn: 40, secondaryDischargeValveDn: 40, secondaryConnectionType: "threaded", secondaryPn: 16, secondarySuctionValveType: "ball", secondaryDischargeValveType: "ball",
    secondaryPumpSuctionPort: { pumpId:"90",dn:40,connection:"threaded",source:"Контрольный проект" }, secondaryPumpDischargePort: { pumpId:"90",dn:40,connection:"threaded",source:"Контрольный проект" } });
  p = refresh(synchronizeCollectors(p),db,true);
  const a = build(p);
  assert.equal(a.components.filter(c=>c.kind==="pump").length,5);
  assert.equal(a.components.filter(c=>c.line?.role==="secondaryCheckValve").length,2);
  assert.equal(a.components.filter(c=>c.line?.role==="primaryCheckValve").length,3);
  assert.ok(!a.components.some(c=>c.line?.role.startsWith("network")));
});

test("expanded flanged branches exceeding the legacy 500-part limit survive reopening", async () => {
  const {realStation}=await import("./fixtures/flange-fasteners.mjs");
  // Use complete, published insertions and the supported 10 working + 3 reserve
  // pumps. The old 6+6 fixture exceeded the reserve limit and had missing inserts.
  const {assembly:a}=await realStation("371",80,"aisi304",10,true,3);
  assert.equal(a.components.filter(c=>c.kind==="pump").length,13);
  assert.ok(a.components.length>500,`Expected a real expanded assembly, got ${a.components.length}`);
  const loaded=model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly:a}))).assembly;
  assert.equal(loaded.components.length,a.components.length); assert.equal(loaded.lineJoints.length,a.lineJoints.length);
  assert.deepEqual(loaded.components.map(c=>c.id),a.components.map(c=>c.id));
});

test("saved insertion keeps its calculated bore and seats, without duplicate constituent flanges", async () => {
  const fixture = await json("./fixtures/insertion-3d.json");
  const {prepareInsertionTemplate} = await loadTs(new URL("../app/model-editor/insertion-template.ts",import.meta.url));
  const {insertionGeometryContext} = await loadTs(new URL("../app/component-insert-3d-server.ts",import.meta.url), { [new URL("../app/auth-server.ts",import.meta.url).href]: 'export const sha256=async()=>"a".repeat(64);' });
  const template = {...prepareInsertionTemplate(fixture.rows[0],insertionGeometryContext(fixture.source,fixture.catalog),{id:"saved-insert",revision:1},0),geometryKey:"a".repeat(64)};
  const p = station("9",65,65,"flanged"), id = "calculated-insertion:saved-insert";
  const left = template.geometry.pieces.find(p=>p.id==="left"), right = template.geometry.pieces.find(p=>p.id==="right");
  p.entities["station-spec"].items = [
    {position:"04.40",section:"discharge",assemblyRole:"primary-pump-insertion",equipmentId:id,name:"Вставка из расчёта",details:"PN25",quantity:3,unit:"шт.",status:"selected"},
    {position:"04.41",section:"discharge",assemblyRole:"primary-pump-flange-weldFlange",equipmentId:left.componentId,name:left.name,details:"PN25",quantity:3,unit:"шт.",status:"selected"},
    {position:"04.42",section:"discharge",assemblyRole:"primary-check-flange-weldFlange",equipmentId:right.componentId,name:right.name,details:"PN25",quantity:3,unit:"шт.",status:"selected"}
  ];
  const data = {...empty,items:{[id]:{equipmentId:id,source:"Сохранённый расчёт",revision:"1",template,length:137,ports:template.geometry.ports,bounds:template.geometry.bounds,fidelity:"parametric",issues:[]}}};
  const a=build(p,data), parts=a.components.filter(c=>c.line);
  assert.equal(parts.length,3); assert.ok(parts.every(c=>c.insertion));
  assert.equal(parts[0].insertion.template.geometry.baseLengthMm,127);
  assert.equal(parts[0].insertion.template.geometry.totalLengthMm,137);
  assert.ok(model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly:a}))).assembly.components.filter(c=>c.line).every(c=>c.insertion));
  const edited = structuredClone(a), c = edited.components.find(c=>c.line);
  c.line.manualGeometry = true; c.insertion.template.geometry.eccentricAngleDeg = 90;
  c.insertion.hiddenPieceIds = ["left"];
  const reloaded = model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly:edited}))).assembly;
  const merged = model.mergeAssembly(reloaded,build(p,data)).components.find(v=>v.id===c.id);
  assert.equal(merged.insertion.template.geometry.eccentricAngleDeg,90);
  assert.deepEqual(merged.insertion.hiddenPieceIds,["left"]); assert.equal(merged.line.manualGeometry,true);
});

test("prepared CAD refresh preserves the canonical mounting frame and manual pose", () => {
  const p=station(), row=p.entities["station-spec"].items.find(r=>r.option==="primaryDischargeValve");
  const data={...empty,items:{[row.equipmentId]:{equipmentId:row.equipmentId,revision:"1",source:"Контрольные монтажные данные",length:120,ports:[{id:"left",point:[0,0,0],axis:[-1,0,0]},{id:"right",point:[120,0,0],axis:[1,0,0]}],fidelity:"missing",issues:[]}}};
  const a=build(p,data), selected=a.components.find(c=>c.line?.role===row.option);
  const moved=model.editComponent(a,{id:selected.id,patch:{position:[10,20,30],rotation:[20,10,15],opacity:.4,hidden:true,locked:true}});
  const hash="f".repeat(64), prepared={version:1,profiles:{},equipment:{[`equipment:${row.equipmentId}`]:{source:"verified.step",sourceHash:hash,bounds:[-30,-30,0,30,30,120],meshUrl:`/model-assets/model-${hash}-v1.stl`,mapping:"reviewed",warnings:[],ports:[{id:"inlet",point:[0,0,0],axis:[0,0,-1],provisional:false},{id:"outlet",point:[0,0,120],axis:[0,0,1],provisional:false}]}}};
  const updated=model.refreshModelAssets(moved,p,pumps,model.combineProfiles(profiles,prepared),data), c=updated.components.find(c=>c.id===selected.id);
  assert.deepEqual(c.position,[10,20,30]);assert.deepEqual(c.rotation,[20,10,15]);assert.equal(c.opacity,.4);assert.equal(c.hidden,true);assert.equal(c.locked,true);
  vecClose(c.ports[0].point,[0,0,0]);vecClose(c.ports[1].point,[120,0,0]);assert.equal(c.shape.kind,"mesh");
  assert.equal(updated.components.filter(c=>c.equipmentId===row.equipmentId).length,3);
});

for (const side of ["suction", "discharge"]) for (const vibration of [false, true]) for (const reducer of [false, true]) {
  test(`${side}: mounting planes, BOM and lengths agree for vibration=${vibration}, reducer=${reducer}`, async () => {
    let p = station("9", reducer ? 80 : 65, reducer ? 80 : 65, "flanged");
    Object.assign(p.entities["station-dn"].pumpSuctionPort, { dn: 65 });
    Object.assign(p.entities["station-dn"].pumpDischargePort, { dn: 65 });
    p.entities["station-settings"].vibrationCompensators = vibration;
    p = refresh(synchronizeCollectors(p), db, true);
    const data = await realLineCatalog(p);
    const a = build(p, data);
    const terminal = side === "suction" ? "primarySuctionValve" : "primaryCheckValve";
    for (const pump of a.components.filter(c => c.kind === "pump")) {
      const chain = a.components.filter(c => c.line?.pumpId === pump.id && c.line.side === side && !c.line.auxiliary);
      const firstValve = chain.findIndex(c => c.line.role === terminal);
      assert.ok(firstValve >= 0);
      const before = chain.slice(0, firstValve).filter(c => !/gasket|flange|collar/i.test(c.line.role));
      assert.deepEqual(before.map(c => c.line.role), [
        ...(vibration ? ["primary-vibration-compensator"] : []),
        ...(reducer ? ["primary-reducer"] : vibration ? ["primary-after-vibration-insertion"] : []),
      ]);
      assert.ok(chain.every(c => c.line.length > 0), "all selected mounting lengths in this fixture are known");
      const start = pump.ports.find(port => port.id === (side === "suction" ? "inlet" : "outlet"));
      const last = chain.at(-1), end = model.worldPoint(last, last.ports.find(port => port.id === last.line.ports[1]).point);
      const axis = model.rotate(start.axis, pump.rotation);
      close(model.subtract(end, model.worldPoint(pump, start.point)).reduce((sum, value, i) => sum + value * axis[i], 0), chain.reduce((sum, c) => sum + c.line.length, 0));
      for (const joint of a.lineJoints.filter(j => chain.some(c => c.id === j.b.componentId) && j.kind !== "seat")) {
        const left = a.components.find(c => c.id === joint.a.componentId), right = a.components.find(c => c.id === joint.b.componentId);
        vecClose(model.worldPoint(left, left.ports.find(port => port.id === joint.a.portId).point), model.worldPoint(right, right.ports.find(port => port.id === joint.b.portId).point));
      }
    }
    for (const row of p.entities["station-spec"].items.filter(row => row.section === side && row.assemblyRole?.startsWith("primary-") && !/flax|error/.test(row.assemblyRole))) {
      close(a.components.filter(c => c.line?.side === side && c.line.role === row.assemblyRole).reduce((sum, c) => sum + c.line.quantity, 0), row.quantity);
    }
    assert.ok(!model.connectionIssues(a).some(i => /несовместимые DN стыка|типы соединения стыка не совпадают|соединение нарушено/.test(i.message)));
  });
}

test("saved scenes remove obsolete pump spacers and hardware even when locked; current equipment and manual parts survive", async () => {
  let p = station("9", 65, 65, "flanged");
  p.entities["station-settings"].vibrationCompensators = true;
  p = refresh(synchronizeCollectors(p), db, true);
  const previous = build(p, await realLineCatalog(p));
  for (const c of previous.components.filter(c => c.line?.role.includes("vibration"))) {
    c.locked = true;
    c.position[2] += 30;
    c.line.manualGeometry = true;
  }
  const legacy = structuredClone(previous.components.find(c => c.line?.role === "primary-after-vibration-insertion"));
  legacy.id = "legacy-pump-spacer"; legacy.line.role = "primary-pump-insertion";
  previous.components.push(legacy);
  const withManual = model.addManualPipe(previous, "manual-pipe");
  p.entities["station-settings"].vibrationCompensators = false;
  p = refresh(synchronizeCollectors(parseProjectConfig(JSON.parse(JSON.stringify(p)))), db, true);
  const generated = build(p, await realLineCatalog(p));
  const restored = model.normalizeEditor(JSON.parse(JSON.stringify({ ...model.emptyEditor(), assembly: withManual }))).assembly;
  const merged = model.mergeAssembly(restored, generated);
  assert.ok(!merged.components.some(c => c.id === legacy.id || c.line?.role.includes("vibration")));
  assert.deepEqual(merged.components.find(c => c.id === "manual-pipe"), restored.components.find(c => c.id === "manual-pipe"));
  assert.deepEqual(merged.components.filter(c => c.kind === "pump").map(c => [c.equipmentId, c.position]), generated.components.filter(c => c.kind === "pump").map(c => [c.equipmentId, c.position]));
  assert.deepEqual(model.mergeAssembly(merged, generated), merged);
});

test("unverified PN25 mounting data stays explicit and introduces no hidden 40 mm spacing", async () => {
  let p = station("9",65,65,"flanged");
  p.entities["station-settings"].vibrationCompensators = true;
  p = refresh(synchronizeCollectors(p),db,true);
  p.entities["station-dn"].pn = 25;
  p = refresh(synchronizeCollectors(p),db,true);
  const a = build(p,await realLineCatalog(p));
  const compensators = a.components.filter(c=>c.line?.role.endsWith("vibration-compensator"));
  assert.ok(compensators.length);
  assert.ok(compensators.every(c=>c.line.length===null && c.line.issues.some(i=>/монтажная длина/.test(i))));
  for (const c of compensators) {
    const joint = a.lineJoints.find(j=>j.a.componentId===c.id);
    const right = a.components.find(item=>item.id===joint.b.componentId);
    vecClose(model.worldPoint(c,c.ports.find(port=>port.id===joint.a.portId).point),model.worldPoint(right,right.ports.find(port=>port.id===joint.b.portId).point));
  }
});

test("all 010C CAD arrows follow +X after normalization and keep their measured mounting planes", async () => {
  const models = await json("../data/line-valve-models.json"), registry = await json("../data/line-valve-registry.json");
  const originals = await json("../data/check-valve-models.json");
  const checks = [...models.rows, ...originals.rows].filter(row => row.series === "010C");
  assert.deepEqual(originals.rows.filter(row=>row.series==="010C").map(row=>row.dn),[32,40,65,80,125,150,200,250]);
  assert.ok(checks.some(row=>row.dn===50&&row.bounds[3]-row.bounds[0]>106));
  for (const row of checks) {
    assert.equal(row.flowDirection,"left-to-right");
    vecClose(model.rotate(row.nativeFlowAxis,row.rotation),[1,0,0]);
    vecClose(model.add(model.rotate([0,0,0],row.rotation),row.position),[0,0,0]);
    vecClose(model.add(model.rotate([0,0,-row.length],row.rotation),row.position),[row.length,0,0]);
    for (const link of registry.models.filter(link=>link.sourceHash===row.sourceHash)) {
      const inlet=link.ports.find(p=>p.id==="inlet"),outlet=link.ports.find(p=>p.id==="outlet");
      vecClose(inlet.point,[0,0,0]);vecClose(outlet.point,[0,0,-row.length]);
      vecClose(inlet.axis,[0,0,1]);vecClose(outlet.axis,[0,0,-1]);
    }
  }
  assert.ok(models.rows.filter(row=>row.series==="017W").every(row=>JSON.stringify(row.rotation)==="[0,0,0]"));
});

test("the DN100 012F catalogue row uses its SolidWorks flanges and downstream ball chamber", async () => {
  const project = station("9",100,100,"flanged");
  const valve = project.entities["station-spec"].items.find(row=>row.option==="primaryCheckValve");
  Object.assign(valve,{equipmentId:"обратные-клапаны-003-r0095",name:"Клапан обратный шаровой фланцевый 012F DN100"});
  const data=await realLineCatalog(project), assembly=build(project,data);
  const checks=assembly.components.filter(c=>c.line?.role==="primaryCheckValve");
  assert.equal(checks.length,3);
  for(const check of checks){
    assert.equal(check.line.length,300);
    assert.ok(check.cadSource.path.endsWith("Клапан обратный шаровой 012F DN100 PN10-16.SLDPRT"));
    vecClose(model.rotate([-1,0,0],check.shape.modelRotation),[1,0,0]);
    vecClose(model.add(model.rotate([150,0,0],check.shape.modelRotation),check.shape.modelPosition),check.ports[0].point);
    vecClose(model.add(model.rotate([-150,0,0],check.shape.modelRotation),check.shape.modelPosition),check.ports[1].point);
  }
});

test("010C arrows follow discharge flow for every working/reserve pump in both circuits on horizontal, vertical and oblique branches", async () => {
  let p=station("9",65,65,"flanged");
  p.entities["station-settings"].stationType="combined";
  Object.assign(p.entities["system-input-2"],{...p.entities["system-input"],workingPumpCount:1,reservePumpCount:1});
  Object.assign(p.entities["station-dn"],{secondarySuctionValveDn:80,secondaryDischargeValveDn:80,secondaryConnectionType:"flanged",secondaryPn:16,secondarySuctionValveType:"butterfly",secondaryDischargeValveType:"butterfly",
    secondaryPumpSuctionPort:{...p.entities["station-dn"].pumpSuctionPort,dn:80},secondaryPumpDischargePort:{...p.entities["station-dn"].pumpDischargePort,dn:80}});
  p=refresh(synchronizeCollectors(p),db,true);
  const data=await realLineCatalog(p);
  for (const axis of [[1,0,0],[0,0,1],[Math.SQRT1_2,0,Math.SQRT1_2]]) {
    const pr=structuredClone(profiles);pr.profiles["9"].ports.find(p=>p.id==="outlet").axis=axis;
    const a=build(p,data,pr),checks=a.components.filter(c=>/CheckValve$/.test(c.line?.role??""));
    assert.equal(checks.length,5);
    for (const c of checks) {
      assert.equal(c.shape.kind,"mesh");
      const arrow=model.rotate(model.rotate([0,0,-1],c.shape.modelRotation),c.rotation);
      const pump=a.components.find(pump=>pump.id===c.line.pumpId),flow=model.rotate(pump.ports.find(p=>p.id==="outlet").axis,pump.rotation);
      vecClose(arrow,flow);
      close(model.distance(model.worldPoint(c,c.ports[0].point),model.worldPoint(c,c.ports[1].point)),c.line.length);
      assert.ok(c.ports.every(p=>!p.provisional));
      assert.ok(!c.line.issues.some(issue=>/направление.*(?:требует проверки|не подтверждено)/i.test(issue)));
    }
  }
});

test("refreshing an old reversed CAD valve corrects its arrow while preserving its saved pose, ports, DN and length", async () => {
  const p=station("9",65,65,"flanged"),data=await realLineCatalog(p),generated=build(p,data),old=structuredClone(generated);
  const valve=old.components.find(c=>c.line?.role==="primaryCheckValve");
  valve.shape.modelRotation=[0,90,0];valve.shape.modelPosition=[valve.line.length,0,0];valve.locked=true;valve.hidden=true;valve.opacity=.4;
  valve.position=model.add(valve.position,[0,100,20]);
  const saved=model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly:old}))).assembly;
  const updated=model.mergeAssembly(saved,generated).components.find(c=>c.id===valve.id);
  assert.deepEqual(updated.position,valve.position);assert.deepEqual(updated.rotation,valve.rotation);assert.deepEqual(updated.ports,generated.components.find(c=>c.id===valve.id).ports);
  assert.equal(updated.line.length,valve.line.length);assert.equal(updated.equipmentId,valve.equipmentId);assert.equal(updated.locked,true);assert.equal(updated.hidden,true);assert.equal(updated.opacity,.4);
  vecClose(model.rotate([0,0,-1],updated.shape.modelRotation),[1,0,0]);
});


test("measured MBL recovery assembles all seven branches and replaces staged valve copies", async()=>{
  const p=station("nu-34f0554f7dc091e4",100,80,"flanged");
  p.entities["station-settings"].stationType="combined";
  Object.assign(p.entities["system-input"],{workingPumpCount:3,reservePumpCount:1});
  Object.assign(p.entities["system-input-2"],p.entities["system-input"],{workingPumpCount:2,reservePumpCount:1});
  Object.assign(p.entities["station-dn"],{secondarySuctionValveDn:100,secondaryDischargeValveDn:80});
  const project=refresh(synchronizeCollectors(p),db,true), data=await realLineCatalog(project), a=build(project,data);
  const pumps=a.components.filter(c=>c.kind==="pump");assert.equal(pumps.length,7);
  for(const pump of pumps){assert.equal(pump.pumpGeometry.envelope,"catalog");assert.notEqual(pump.pumpGeometry.schematic,true);assert.deepEqual(pump.pumpGeometry.dimensionsMm,[973,450,564]);for(const side of ["suction","discharge"])assert.ok(a.components.some(c=>c.line?.pumpId===pump.id&&c.line.side===side));}
  const line=a.components.find(c=>c.line&&!c.line.auxiliary&&c.equipmentId);
  const staged={...line,id:`spec-${line.line.specPosition}-equipment:${line.equipmentId}-0`,line:undefined,position:[2000,0,100]};
  const manual={...staged,id:"manual-user-valve",sourceKey:"manual"};
  const old={...a,components:[...pumps,staged,manual]};
  const recovered=model.mergeAssembly(old,a);
  assert.equal(recovered.components.some(c=>c.id===staged.id),false);
  assert.ok(recovered.components.some(c=>c.id===manual.id));
  assert.equal(recovered.components.filter(c=>c.id.startsWith("spec-")).length,0);
  for(const j of recovered.lineJoints){const from=model.portPoint(recovered,j.a),to=model.portPoint(recovered,j.b);if(from&&to)vecClose(from,to);}
});

test("discharge butterfly rolls 90 degrees toward suction without moving either mating plane", async () => {
  const {addLineAssemblies,dischargeValveUp}=await loadTs(new URL("../app/model-editor/line-assembly.ts",import.meta.url));
  for (const axis of [[0,0,1],[0,0,-1],[1,0,0]]) for (const toward of [[-1,0,0],[1,0,0],[0,-1,0]]) {
    const up=dischargeValveUp(axis,toward), before=model.rotate([0,0,1],mountingRotation([1,0,0],axis));
    close(up.reduce((s,v,i)=>s+v*axis[i],0),0);
    close(up.reduce((s,v,i)=>s+v*before[i],0),0);
    assert.ok(up.reduce((s,v,i)=>s+v*toward[i],0)>=-1e-6);
  }
  for (const prefix of ["primary","secondary"]) for (const inletX of [-200,200]) {
    const p=station("9",80,80,"flanged");
    const circuit=prefix==="primary"?1:2, pumpId=circuit===1?"pump-1-0":"pump-2-0";
    Object.assign(p.entities[circuit===1?"system-input":"system-input-2"],{workingPumpCount:1,reservePumpCount:0});
    const rows=[{position:"v",section:"discharge",option:`${prefix}DischargeValve`,name:"Затвор DENDOR 017W",details:"PN16 · редуктор",quantity:1,status:"selected",equipmentId:"valve"},
      {position:"c",section:"discharge",option:`${prefix}CheckValve`,name:"Обратный клапан",details:"PN16",quantity:1,status:"selected",equipmentId:"check"},
      {position:"s",section:"suction",option:`${prefix}SuctionValve`,name:"Затвор DENDOR 017W",details:"PN16",quantity:1,status:"selected",equipmentId:"valve"}];
    p.entities["station-spec"].items=rows;
    const pump={...build(p).components.find(c=>c.kind==="pump"),id:pumpId,position:[100,200,300],rotation:[0,0,0],ports:[{id:"inlet",point:[inletX,0,0],axis:[Math.sign(inletX),0,0]},{id:"outlet",point:[0,0,100],axis:[0,0,1]}]};
    const geometry={length:56,ports:[{id:"left",point:[0,0,0],axis:[-1,0,0],up:[0,0,1]},{id:"right",point:[56,0,0],axis:[1,0,0],up:[0,0,1]}],fidelity:"cad",issues:[],source:"test",revision:"1"};
    const data={...empty,items:{valve:{...geometry,equipmentId:"valve"},check:{...geometry,equipmentId:"check"}}};
    const base={...build(p),components:[pump]};
    const turned=addLineAssemblies(base,p,profiles,data);
    const unchangedProject=structuredClone(p);unchangedProject.entities["station-spec"].items[0].name="Кран";
    const original=addLineAssemblies(base,unchangedProject,profiles,data);
    for(const c of turned.components.filter(c=>c.line)) {
      const old=original.components.find(o=>o.id===c.id);
      for(const port of c.ports)vecClose(model.worldPoint(c,port.point),model.worldPoint(old,port.point));
      if(c.line.role===`${prefix}DischargeValve`)vecClose(model.rotate([0,0,1],c.rotation),[Math.sign(inletX),0,0]);
      else vecClose(c.rotation,old.rotation);
    }
    const merged=model.mergeAssembly(original,turned), id=turned.components.find(c=>c.line?.role===`${prefix}DischargeValve`).id;
    vecClose(merged.components.find(c=>c.id===id).rotation,turned.components.find(c=>c.id===id).rotation);
    const manual=structuredClone(original), changed=manual.components.find(c=>c.id===id);changed.locked=true;changed.rotation=[12,34,56];
    vecClose(model.mergeAssembly(manual,turned).components.find(c=>c.id===id).rotation,[12,34,56]);
    assert.deepEqual(turned.lineJoints,original.lineJoints);
  }
});
test("vertical inline discharge handles point up in both circuits and saved automatic valves rotate in place", () => {
  const p = createProject();
  p.entities["station-settings"].stationType = "combined";
  const pumpId = "inline-roll-test";
  const pipePorts = [
    { id: "left", point: [3, 0, 0], axis: [-1, 0, 0], up: [0, 0, 1] },
    { id: "right", point: [59, 0, 0], axis: [1, 0, 0], up: [0, 0, 1] },
  ];
  for (const [prefix, input] of [["primary", "system-input"], ["secondary", "system-input-2"]]) {
    Object.assign(p.entities[input], { selectedPumpId: pumpId, workingPumpCount: 1, reservePumpCount: 1 });
    for (const [name, option, side] of [
      ["Затвор DENDOR 017W", "DischargeValve", "discharge"],
      ["Затвор DENDOR 017W", "SuctionValve", "suction"],
      ["Обратный клапан", "CheckValve", "discharge"],
    ]) {
      p.entities["station-spec"].items.push({ name, option: prefix + option, section: side,
        position: prefix + option, quantity: 2, status: "selected", equipmentId: "roll-qa",
        details: "PN16 · рукоятка", description: "" });
    }
  }
  const profile = { bounds: [-100, -50, 0, 100, 50, 300], ports: [
    { id: "inlet", point: [-100, 0, 60], axis: [-1, 0, 0] },
    { id: "outlet", point: [100, 0, 60], axis: [1, 0, 0] },
  ], source: "fixture.step", sourceHash: "1".repeat(64), mapping: "test", warnings: [] };
  const geometry = { equipmentId: "roll-qa", kind: "valve", length: 56, ports: pipePorts,
    fidelity: "cad", issues: [], revision: "fixture", source: "Fixture" };
  const make = (orientation, type = "inline") => model.buildAssembly(p,
    [{ id: pumpId, manufacturer: "Fixture", series: "TEST", model: "QA", type, mounting: { orientation }, dimensions: {} }],
    { version: 1, profiles: { [pumpId]: profile } }, { ...empty, items: { "roll-qa": geometry } });
  const old = make("horizontal"), vertical = make("vertical"), defaultInline = make(undefined);
  const isDischargeValve = c => /DischargeValve$/.test(c.line?.role ?? "");
  const valves = vertical.components.filter(isDischargeValve);
  assert.equal(valves.length, 4);
  assert.deepEqual([...new Set(valves.map(c => c.line.circuit))], [1, 2]);
  for (const c of vertical.components.filter(c => c.line)) {
    const before = old.components.find(o => o.id === c.id);
    for (const port of c.ports) vecClose(model.worldPoint(c, port.point), model.worldPoint(before, port.point));
    if (isDischargeValve(c)) {
      vecClose(model.rotate([0, 0, 1], c.rotation), [0, 0, 1]);
      vecClose(model.rotate([0, 0, 1], defaultInline.components.find(x => x.id === c.id).rotation), [0, 0, 1]);
      close(model.rotate([0, 0, 1], before.rotation)[2], 0);
    } else {
      vecClose(c.rotation, before.rotation);
    }
  }
  assert.deepEqual(vertical.lineJoints, old.lineJoints);

  const saved = structuredClone(old);
  const savedValves = saved.components.filter(isDischargeValve);
  savedValves[1].locked = true;
  savedValves[2].rotation = [30, 0, 0];
  const recovered = model.recoverInlineDischargeValvePose(saved, vertical);
  assert.deepEqual(recovered.lineJoints, saved.lineJoints);
  for (const i of [0, 3]) {
    const before = savedValves[i], after = recovered.components.find(c => c.id === before.id);
    vecClose(model.rotate([0, 0, 1], after.rotation), [0, 0, 1]);
    for (const port of before.ports) vecClose(model.worldPoint(before, port.point), model.worldPoint(after, port.point));
  }
  for (const i of [1, 2]) {
    assert.deepEqual(recovered.components.find(c => c.id === savedValves[i].id), savedValves[i]);
  }
  assert.equal(model.recoverInlineDischargeValvePose(recovered, vertical), recovered);
});
