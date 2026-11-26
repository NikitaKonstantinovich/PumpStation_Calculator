import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";

const load = path => loadTs(new URL("../app/" + path + ".ts", import.meta.url));
const { addLineAssemblies } = await load("model-editor/line-assembly");
const { measuredBranchEndpoints } = await load("model-editor/elevation-probe");
const { parseInsertionTemplate } = await load("model-editor/insertion-types");
const { elevationRoute } = await load("elevation-route");
const { worldPoint, rotate, distance, portPoint } = await load("model-editor/model");
const { defaultCollectorMount } = await load("model-editor/collector-types");
const { cadContents, cadComponentRows, snapshotKey } = await load("cad-export");
const zero = [0,0,0], primary = "pump-1-main-0", jockey = "pump-2-jockey-0";
const profiles = {version:1,profiles:{}}, stock = {name:"Ст20",componentId:"pipe",source:"fixture"};
const shape = {kind:"flange",lengthMm:13,outerMm:100,innerMm:45};
const port = (id, point, axis) => ({id,point,axis,connection:"flanged",plane:"mating-face",provisional:true});
const data = {version:1,revision:"fixture",items:{valve:{equipmentId:"valve",source:"fixture",revision:"1",length:45,
  fidelity:"parametric",issues:[],ports:[port("left",zero,[-1,0,0]),port("right",[45,0,0],[1,0,0])]},
  flange:{shape,fidelity:"parametric",source:"fixture"}},issues:[]};
const common = {position:zero,rotation:zero,parameters:{length:500,width:200,height:400,diameter:10,routeOffset:0},sourceNote:"fixture",opacity:1,hidden:false,locked:false};
function pump(id,y,z,halfLength) {
  return {...common,id,name:id,kind:"pump",position:[0,y,z],ports:[port("inlet",[-halfLength,0,0],[-1,0,0]),port("outlet",[halfLength,0,0],[1,0,0])]};
}
function collector(side) {
  const sign = side === "suction" ? -1 : 1, axis = [0,sign,0];
  const main = {componentId:"header",lengthMm:1400,outerMm:120,innerMm:112,source:"fixture"};
  const branches = [primary,jockey].map((id,i) => ({id:"branch-"+id,portId:id,role:"branch",circuit:i+1,name:id,componentId:"pipe",source:"fixture",
    origin:[i*450,0,0],axis,outerMm:42.4,innerMm:36.4,endMm:112,calculatedLengthMm:112,joint:"saddle-on-surface"}));
  const ports = branches.map(b => port(b.portId,[b.origin[0],sign*117,0],axis));
  const pieces = branches.map((b,i) => ({id:b.id+"-weldFlange",componentId:"flange",name:"фланец",role:"weldFlange",auxiliary:false,source:"fixture",
    position:ports[i].point,rotation:zero,shape,ports:[],fidelity:"parametric"}));
  const template = {version:1,ruleVersion:3,side,mount:defaultCollectorMount(),main,branches,pieces,ports,issues:[],assumptions:[],bounds:[-700,-170,-60,700,170,60]};
  return {...common,id:"collector-"+side,name:side,kind:"collector",ports,collector:{template,hiddenPieceIds:[]}};
}
const sides = ["suction","discharge"];
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-6,`${a} ≠ ${b}`);
const cadPoint = (part, point) => [0,1,2].map(j =>
  1000*part.transform[9+j] + point.reduce((sum,n,i)=>sum+n*part.transform[3*i+j],0));
for (const [drop,threaded] of [[90,false],[-12,true],[0,false]]) test("Offset and direct branches close on both sides, Δ="+drop, async () => {
  const base = {version:1,sourceFingerprint:"fixture",components:[pump(primary,0,200,240),pump(jockey,450,200-drop,50),...sides.map(collector)]};
  const rows = sides.flatMap(side => ["primary","secondary"].map(prefix => ({position:prefix+side,section:side,
    option:prefix+(side === "suction" ? "SuctionValve" : "DischargeValve"),equipmentId:"valve",quantity:1,name:"Арматура",details:"PN16",status:"selected"})));
  const project = {entities:{"station-spec":{items:rows},"system-input":{workingPumpCount:1},"system-input-2":{workingPumpCount:1}}};
  const before = addLineAssemblies(base,project,profiles,data);
  const endpoints = measuredBranchEndpoints(before);
  assert.ok(endpoints.filter(e => e.circuit === 1).every(e => e.alignedFace));
  const measured = endpoints.filter(e => e.circuit === 2);
  assert.ok(measured.every(e => !e.alignedFace));
  assert.equal(measured.length,2);
  for (const {side,deltaZMm,horizontalMm,availableStubTrimMm} of measured) {
    near(deltaZMm,-drop); near(availableStubTrimMm,52);
    const outward = side === "suction" ? 80 : 0, trim = outward ? 0 : 20;
    const end = threaded ? {role:"threadEnd",lengthMm:38,outerDiameterMm:42.4,outletDiameterMm:42.4,...stock} :
      {role:"weldFlange",lengthMm:5,outerDiameterMm:100,outletDiameterMm:100,targetBoreMm:48,...stock,componentId:"flange"};
    const overlap = threaded ? 10 : 0;
    const fittings = {outerDiameterMm:42.4,innerDiameterMm:36.4,material:"st20",pn:16,branchDn:32,valveDn:32,connection:threaded ? "threaded" : "flanged",
      pipe:stock,bend:{...stock,componentId:"bend"},endLengthMm:end.lengthMm,endPieces:[end]};
    const route = elevationRoute(horizontalMm + trim + outward,deltaZMm,48,end.lengthMm - overlap);
    if (Math.abs(drop) < 20) { assert.ok(route.angleDeg < 45); near(route.diagonalMm,0); }
    rows.push({quantity:1,section:side,option:side+"Collector",details:"PN16",elevationCollectorAdjustment:{outwardMm:outward,directPumpIds:[primary]}},
      {position:"elevation-"+side,name:"Вставка",section:side,quantity:1,details:"PN16",status:"selected",
        elevationInsertion:{version:1,side,circuit:2,pumpIds:[jockey],stubTrimMm:trim,route,fittings,parts:[]}});
  }
  const station = addLineAssemblies(base,project,profiles,data);
  const cad = cadContents(station,rows);
  const elbows = cad.instances.filter(part => part.geometry.kind === "elbow");
  assert.equal(elbows.length,drop ? 4 : 0);
  for (const previous of drop ? [undefined,"revolved-elbow-v1"] : []) {
    const old = structuredClone(cad.instances);
    for (const part of old.filter(p=>p.geometry.kind==="elbow")) {
      assert.equal(part.geometry.fabricationRevision,"solidworks-elbow-v2");
      if (previous) part.geometry.fabricationRevision=previous;
      else delete part.geometry.fabricationRevision;
    }
    assert.notEqual(await snapshotKey(cad.instances),await snapshotKey(old));
    const oldRows = cadComponentRows(old);
    for (const row of cadComponentRows(cad.instances).filter(row=>row.instances.some(part=>part.geometry.kind==="elbow"))) {
      assert(!oldRows.some(oldRow=>oldRow.canonical===row.canonical), "Previously exported inserts need a new build");
    }
  }
  for (const side of sides) {
    const insertion = station.components.find(c => c.id === `line-${jockey}-${side}-elevation`);
    const {geometry} = insertion.insertion.template;
    assert.ok(parseInsertionTemplate(insertion.insertion.template));
    if (!threaded) {
      near(geometry.pieces.find(p=>p.id === "armature").shape.innerMm,48);
      near(data.items.flange.shape.innerMm,45);
    }
    assert.equal(geometry.pieces.filter(p=>p.shape.kind === "elbow").length,drop ? 2 : 0);
    const assemblyJoints = station.lineJoints.filter(j => j.id.startsWith(insertion.id) || j.id === `line-end-collector-${side}-${primary}`);
    assert.equal(assemblyJoints.length,3);
    for (const joint of assemblyJoints) near(distance(portPoint(station,joint.a),portPoint(station,joint.b)),joint.overlap);
    const header = station.components.find(c => c.id === "collector-"+side);
    const saved = before.components.find(c => c.id === header.id);
    const directPort = c => c.ports.find(p => p.id === primary);
    near(distance(worldPoint(header,directPort(header).point),worldPoint(saved,directPort(saved).point)),0);
    near(distance(header.position,saved.position),side === "suction" ? 80 : 0);
    assert.deepEqual(header.collector.template.pieces.map(p=>p.id),["branch-"+primary+"-weldFlange"]);
    if (!drop) {
      assert.deepEqual(geometry.pieces.map(p=>p.id),["horizontal-pipe","armature"]);
      continue;
    }
    const [first,second] = geometry.pieces.filter(p=>p.shape.kind === "elbow");
    const theta = first.shape.bendAngleDeg*Math.PI/180, r = first.shape.bendRadiusMm;
    const farFace = p => worldPoint(p,[r*Math.sin(theta),0,r*(1-Math.cos(theta))]);
    for (const bend of [first,second]) {
      const part=elbows.find(p=>p.componentId===insertion.id && p.pieceId===bend.id);
      assert.equal(part.subassembly?.id,insertion.id);
      const cutAngle = String(Number(bend.shape.bendAngleDeg.toFixed(6))).replace(".",",");
      assert.equal(part.detailName,`Отвод ${cutAngle}° Ø42,4×3 мм R48 мм · Ст20`);
      assert.equal(part.name,part.detailName);
      for (const key of ["outerMm","innerMm","bendRadiusMm","bendAngleDeg"]) assert.equal(part.geometry[key],bend.shape[key]);
      near(distance(cadPoint(part,zero),worldPoint(insertion,bend.position)),0);
      near(distance(cadPoint(part,[r*Math.sin(theta),0,r*(1-Math.cos(theta))]),worldPoint(insertion,farFace(bend))),0);
    }
    const diag = geometry.pieces.find(p => p.id === "diagonal-pipe");
    if (diag) {
      near(distance(diag.position,farFace(first)),0);
      near(distance(worldPoint(diag,[diag.shape.lengthMm,0,0]),farFace(second)),0);
      const outletTangent = rotate([Math.cos(theta),0,Math.sin(theta)],first.rotation);
      near(distance(rotate([1,0,0],diag.rotation),outletTangent),0);
    } else near(distance(farFace(first),farFace(second)),0);
  }
});
