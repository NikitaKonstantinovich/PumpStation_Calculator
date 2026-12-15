import test from "node:test";
import assert from "node:assert/strict";
import {loadTs} from "./load-ts.mjs";
import {readFile} from "node:fs/promises";
import {hardware,realStation,model} from "./fixtures/flange-fasteners.mjs";
const {rebuildFasteners}=await loadTs(new URL("../app/model-editor/flange-fasteners.ts",import.meta.url));
const {waferFastenerLength}=await loadTs(new URL("../app/wafer-fastener-length.ts",import.meta.url));
const hash="6f37639db64dafa2ca7bff1e788143ad6e58de128ba723612abb52c1cd803cd3";
test("SMA uses its four-hole STEP base and keeps an oversized DN150 bolt out of the parts list", async () => {
  const {pump} = JSON.parse(await readFile(new URL("../data/pump-catalog/sma-1308.json", import.meta.url), "utf8"));
  const {pumpJointDrilling, pumpFlangeSeat} = await loadTs(new URL("../app/pump-flange-seat.ts", import.meta.url));
  const {lineSpecParts, selectJointFasteners} = await loadTs(new URL("../app/line-spec-parts.ts", import.meta.url));
  assert.deepEqual([pump.power, pump.price, pump.priceCurrency, pump.priceKind], [200, 23564, "USD", "list"]);
  assert.deepEqual(pump.mounting.frameV1.cad.pointsMm, [[300,-262.5,-545],[1400,-262.5,-545],[300,262.5,-545],[1400,262.5,-545]]);
  const rows = [], db = {items:[]};
  const stack = side => ({gaskets:1, thickness:0, flangeThickness:50,
    pumpDrilling:pumpJointDrilling(pump, side, pumpFlangeSeat(pump, side))});
  assert.deepEqual(stack("inlet").pumpDrilling, {circle:240, holes:8, holeDiameterMm:18, pn:16});
  lineSpecParts(rows, "suction", "sma", {material:"st20"}, db, {components:[]}).fasteners("pump-fasteners", 150, 16, 1, stack("inlet"));
  assert.equal(rows.length, 3);
  assert(rows.every(row => row.status === "clarify" && !row.equipmentId && row.details.includes("8 × Ø18")));
  assert.equal(selectJointFasteners(db, "st20", 125, 16, stack("outlet")).diameter, 16);
});
function joint(side,holes=8,sourceHash=hash){
 const inlet=side==="inlet",origin=inlet?[0,0,0]:[100,0,180],axis=inlet?[-1,0,0]:[0,0,1];
 const pose={position:model.add(origin,axis.map(n=>n*2)),rotation:inlet?[0,0,180]:[0,-90,0]};
 const base={kind:"equipment",name:"Fixture",hidden:false,locked:false,opacity:1,sourceNote:"Test mounting dimensions",parameters:{length:19,width:200,height:200,diameter:80,routeOffset:0}};
 const pump={...base,id:"pump-1-test-0",kind:"pump",position:[0,0,0],rotation:[0,0,0],cadSource:{hash:sourceHash,path:"measured-NIS.step"},ports:[{id:side,point:origin,axis,connection:"flanged",dn:inlet?80:65,pn:16}]};
 const flange={...base,...pose,id:"counterflange",shape:{kind:"flange",lengthMm:inlet?19:23,outerMm:inlet?200:185,innerMm:inlet?94:81,boltCircleMm:inlet?160:145,boltHoles:holes,boltHoleMm:18},ports:[{id:"left",point:[0,0,0],axis:[-1,0,0],connection:"flanged",dn:inlet?80:65,pn:16}]};
 // One gasket joins the mating faces. Its two ports belong to one bolt stack.
 const gasket={...base,id:"seal",position:origin,rotation:inlet?[0,0,180]:[0,-90,0],line:{role:"pump-gasket"},ports:[{id:"left",point:[0,0,0],axis:[-1,0,0],connection:"flanged"},{id:"right",point:[2,0,0],axis:[1,0,0],connection:"flanged"}]};
 return rebuildFasteners({version:1,sourceFingerprint:"measured-NIS-fixture",fastenerCatalog:hardware,components:[pump,flange,gasket],lineJoints:[{id:"pump-seal",a:{componentId:pump.id,portId:side},b:{componentId:gasket.id,portId:"left"},kind:"face",overlap:0,provisional:true},{id:"seal-flange",a:{componentId:gasket.id,portId:"right"},b:{componentId:flange.id,portId:"left"},kind:"face",overlap:0,provisional:true}]});
}

test("NIS native flange measurements generate inlet hardware and reject the actual 4/8 outlet mismatch",()=>{
 const inlet=joint("inlet").components.find(c=>c.fastener);
 assert.equal(inlet.fastener.status,"ready",inlet.fastener.issues.join("; "));assert.equal(inlet.fastener.count,8);assert.equal(inlet.fastener.grip,41);
 const mismatch=joint("outlet").components.find(c=>c.fastener);
 assert.equal(mismatch.fastener.status,"blocked");assert.match(mismatch.fastener.issues.join(" "),/Сверловка|Число отверстий/);
 const wrongSource=joint("inlet",8,"0".repeat(64)).components.find(c=>c.fastener);
 assert.equal(wrongSource.fastener.status,"blocked");assert.match(wrongSource.fastener.issues.join(" "),/нет подтверждённых отверстий/);
});

test("pump flange grip follows the verified STEP and the sealing face of each port", async () => {
 const {pumpFlangeSeat}=await loadTs(new URL("../app/pump-flange-seat.ts",import.meta.url));
 const {measuredFlangeSeat}=await loadTs(new URL("../app/model-editor/cad-flange-mount.ts",import.meta.url));
 const {resources}=await import("./fixtures/station-specification.mjs");
 // CDM3, CDM42, NIS, ONIS MV and the two slotted VANDJORD CRV flanges.
 for (const [id, thickness] of [["95",18],["371",25],["970",20],["nu-8cb869d819c90d0f",20],["nu-bc750d3f2be17b5c",18]]) {
   const pump=resources.pumps.find(p=>p.id===id);
   for(const side of ["inlet","outlet"]) assert.equal(pumpFlangeSeat(pump,side)?.thickness,thickness,id+" "+side);
 }
 const unreviewed={...resources.pumps.find(p=>p.id==="95"),id:"missing-cad-profile"};
 assert.equal(pumpFlangeSeat(unreviewed,"inlet"),undefined);
 const outlet={id:"outlet",point:[100,0,180],axis:[0,0,1]};
 assert.equal(measuredFlangeSeat(hash,outlet)?.thickness,20);
 for(const invalid of [{...outlet,id:"inlet"},{...outlet,point:[100,2,180]},{...outlet,connection:"threaded"}]) {
   assert.equal(measuredFlangeSeat(hash,invalid),undefined);
 }
 assert.equal(measuredFlangeSeat("0".repeat(64),outlet),undefined);
});

test("CDM3-10 exact STEP confirms each port independently and retains reference and mismatched warnings", async () => {
 const {readFile}=await import("node:fs/promises");
 const catalogue=JSON.parse(await readFile(new URL("../data/prepared-pump-cad-models.json",import.meta.url),"utf8"));
 const {profile,scope,...entry}=catalogue.models["CNP:CDM:1100092239"];
 const {confirmedCdmFlangePort}=await loadTs(new URL("../app/model-editor/cdm-cad-ports.ts",import.meta.url));
 const {cadFlangeMount}=await loadTs(new URL("../app/model-editor/cad-flange-mount.ts",import.meta.url));
 const nozzle={type:"flanged",dn:25,maxPressure:25};
 const pump={...entry,id:"CNP:CDM:1100092239",inlet:nozzle,outlet:nozzle};
 for(const [i,id] of ["inlet","outlet"].entries()){
   const port={id,point:[i?250.001:0,0,0],axis:[i?1:-1,0,0],dn:25,connection:"flanged"};
   assert.ok(confirmedCdmFlangePort(pump,profile,scope,port,16));
   const m=cadFlangeMount(profile.sourceHash,port);
   assert.equal(m.holes.length,4);assert.ok(Math.abs(m.holeDiameter-14)<.001);
   assert.deepEqual([m.seat.landRadius,m.seat.exitRadius,m.seat.projection],[13,7,25]);
   assert.ok(m.seat.washerClear && m.seat.hexClear);
   assert.equal(confirmedCdmFlangePort(pump,profile,"model_reference",port,16),false);
   assert.equal(confirmedCdmFlangePort(pump,{...profile,sourceHash:"0".repeat(64)},scope,port,16),false);
   assert.equal(confirmedCdmFlangePort(pump,profile,scope,{...port,dn:32},16),false);
   assert.equal(confirmedCdmFlangePort(pump,profile,scope,{...port,id:i?"inlet":"outlet"},16),false);
   assert.equal(confirmedCdmFlangePort(pump,profile,scope,port,40),false);
 }
});

test("a provisional port beyond the joint does not mark its bolted neighbour provisional",()=>{
 const a=joint("inlet"), flange=a.components.find(c=>c.id==="counterflange");
 flange.ports.push({id:"far-thread",point:[19,0,0],axis:[1,0,0],connection:"threaded",provisional:true});
 const issues=()=>rebuildFasteners(a).components.find(c=>c.fastener).fastener.issues.join(" ");
 assert.doesNotMatch(issues(),/Предварительн/);
 flange.ports[0].provisional=true;
 assert.match(issues(),/Предварительные монтажные базы.*Fixture \(left\)/);
});

test("CDM10 inlet accepts a 20 mm projection and blocks a 25 mm rod against the casting",async()=>{
 const {readFile}=await import("node:fs/promises");
 const hash=JSON.parse(await readFile(new URL("../public/model-assets/manifest.json",import.meta.url),"utf8")).profiles["214"].sourceHash;
 const a=joint("inlet",4,hash),pump=a.components.find(c=>c.kind==="pump"),mate=a.components.find(c=>c.id==="counterflange");
 pump.ports[0].dn=40;mate.ports[0].dn=40;
 Object.assign(mate.shape,{lengthMm:18,outerMm:150,innerMm:48,boltCircleMm:110});
 for(const [length,status] of [[60,"ready"],[65,"blocked"]]){
   a.fastenerCatalog={...hardware,items:hardware.items.filter(h=>h.kind!=="bolt" || h.length===length)};
   const b=rebuildFasteners(a).components.find(c=>c.fastener).fastener;
   assert.equal(b.grip,40);assert.equal(b.dimensions.length,length);assert.equal(b.status,status,b.issues.join(" "));
   if(status==="blocked")assert.match(b.issues.join(" "),/стержень пересекает корпус/);
 }
});

test("DN125 valve hardware matches CAD body and stamped seats in specification and 3D", async () => {
  const { project, assembly } = await realStation("371", 125, "aisi304", 1);
  const rows = project.entities["station-spec"].items;
  const ringId = "фланцы-004-r0082";
  const insertFlange = assembly.components.flatMap(c => c.insertion?.template.geometry.pieces ?? [])
    .find(p => p.shape.kind === "flange" && p.shape.boltCircleMm === 210);
  assert.equal(insertFlange?.componentId, ringId);
  assert.equal(insertFlange.shape.lengthMm, 29);
  for (const side of ["suction", "discharge"]) {
    const bom = project.entities["station-collectors"][side].calculation.bom;
    assert.equal(bom.find(row => row.role === "branch1-looseFlange")?.componentId, ringId);
  }
  const valveRows = rows.filter(r => r.assemblyRole === "primary-valve-fasteners-bolts");
  assert.equal(valveRows.length, 2);
  for (const row of valveRows) {
    assert.match(row.name, /М16х140/);
    assert.equal(row.price, 76.7);
    assert.equal(row.quantity, 8);
    assert.match(row.details, /141 мм/);
  }
  const valveIds = new Set(assembly.components.filter(c => /primary(?:Suction|Discharge)Valve/.test(c.line?.role ?? "")).map(c => c.id));
  const sets = assembly.components.map(c => c.fastener).filter(f => f?.members.some(id => valveIds.has(id)));
  assert.equal(sets.length, 2);
  for (const fastener of sets) {
    assert.equal(fastener.status, "ready", fastener.issues.join("; "));
    assert.equal(fastener.dimensions.length, 140);
    assert.ok(Math.abs(fastener.minimumLength - 139) < 1e-6);
    assert.equal(fastener.hardware.rod.id, "hardware-grover-bl03116140z");
  }
  const studs = rows.find(r => r.assemblyRole === "primary-check-fasteners-studs");
  assert.match(studs.name, /М16х180/);
});

test("CAD length corrections apply only to the matching series, PN and nominal execution",()=>{
 const item={family:"Затвор 017W"};
 assert.equal(waferFastenerLength(item,125,16,55).thickness,56);
 assert.equal(waferFastenerLength(item,80,16,45).thickness,46);
 assert.equal(waferFastenerLength(item,125,25,55).thickness,55);
 assert.equal(waferFastenerLength(item,125,16,100).thickness,100);
 assert.equal(waferFastenerLength(item,125,16,null).thickness,null);
 assert.equal(waferFastenerLength({family:"Другая арматура"},125,16,55).thickness,55);
});
