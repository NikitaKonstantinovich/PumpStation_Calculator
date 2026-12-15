import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

const { elevationInsertionFittings, elevationInsertionBom, reallocateElevationCollectorTerminals } =
  await loadTs(new URL("../app/elevation-insertion-bom.ts",import.meta.url));
const { elevationRoute } = await loadTs(new URL("../app/elevation-route.ts",import.meta.url));
const { elevationTemplate } = await loadTs(new URL("../app/model-editor/elevation-template.ts",import.meta.url));
const { calculateCollector } = await loadTs(new URL("../app/collector-calculations.ts",import.meta.url));
const json = async path => JSON.parse(await readFile(new URL(path,import.meta.url),"utf8"));
const db = {items:(await json("../public/binding-components.json")).items,collectorCatalog:await json("../public/collector-catalog.json")};
const request = {material:"st20",pn:16,branchDn:32,valveDn:32,connection:"threaded",side:"discharge",circuit:2};
const near = (actual, expected) => assert.ok(Math.abs(actual-expected) < 1e-6,`${actual} != ${expected}`);
const forRoute = (f,h,z,database = db) => elevationInsertionBom(f,elevationRoute(h,z,f.bendRadiusMm,f.endLengthMm),database);

test("exported elbow uses the stock wall, even when the welded pipe has a different wall", () => {
  const f = elevationInsertionFittings(db,{...request,pn:10});
  near(f.bend.section.innerMm,42.4-2*2.6);
  assert.notEqual(f.bend.section.innerMm,f.innerDiameterMm);
  const route = elevationRoute(250,-65,f.bendRadiusMm,f.endLengthMm);
  const make = fittings => elevationTemplate(route,fittings,{name:"Вставка",position:"1"},{},{items:{}});
  const pieces = make(f).geometry.pieces;
  for (const id of ["first-bend","second-bend"]) {
    const {shape} = pieces.find(piece => piece.id===id);
    assert.equal(shape.outerMm,f.bend.section.outerMm);
    assert.equal(shape.innerMm,f.bend.section.innerMm);
  }
  assert.equal(pieces.find(piece => piece.id==="diagonal-pipe").shape.innerMm,f.innerDiameterMm);
  const legacy = make({...f,bend:{...f.bend,section:undefined}});
  assert.equal(legacy.geometry.pieces.find(piece=>piece.id==="first-bend").shape.innerMm,f.innerDiameterMm);
  assert(legacy.warnings.some(w=>w.includes("сечение присоединяемой трубы")));
});

test("largest stainless 3D elbows use the catalogue OD and tabulated centreline radius", () => {
  for (const [dn,outerMm,radius] of [[700,711,1067],[800,813,1219]]) {
    const f=elevationInsertionFittings(db,{...request,material:"aisi304",branchDn:dn,valveDn:dn,connection:"flanged"});
    assert.equal(f.bend.section.outerMm,outerMm);
    assert.equal(f.bendRadiusMm,radius);
  }
});

test("actual steel DN32 branch, one stock 90° elbow, two bends, a threaded end and every butt joint", () => {
  const f = elevationInsertionFittings(db,request);
  assert.deepEqual(f.issues,[]);
  assert.equal(f.bend.componentId,"отводы-001-r0015");
  assert.equal(f.bendRadiusMm,48);
  assert.equal(f.endLengthMm,38);
  assert.equal(f.endPieces[0].componentId,"thread-end:dnru-d270-18513");
  assert.equal(f.endPieces[0].threadLengthMm,13);
  assert.equal(f.endPieces[0].thread,"G1 1/4");
  const b = forRoute(f,200,-65);
  assert.deepEqual(b.issues,[]);
  assert.equal(b.parts.find(p => p.role === "bends").quantity,1);
  assert.equal(b.parts.find(p => p.role === "bends").cost,49);
  assert.equal(b.parts.find(p => p.role === "threadEnd").cost,34.16);
  assert.equal(b.parts.filter(p => p.role.startsWith("weld-")).length,5);
  for (const w of b.parts.filter(p => p.role.startsWith("weld-"))) near(w.quantity,2 * Math.PI * 42.4 / 1000);
  near(b.price,b.parts.reduce((s,p) => s+p.cost,0));
});

test("short rise trims both elbows and removes the intermediate pipe and one weld; an impossible route is unpriced", () => {
  const f = elevationInsertionFittings(db,request);
  const b = forRoute(f,200,8), rows = b.parts.map(p => p.role);
  assert.deepEqual(b.issues,[]);
  assert.match(b.parts[0].source,/Обрезать каждый/);
  assert.ok(!rows.includes("diagonal-pipe") && rows.includes("weld-elbow-pair"));
  assert.equal(rows.filter(v => v.startsWith("weld-")).length,4);
  assert.equal(forRoute(f,12,65).price,null);
});

test("a horizontal continuation needs no bend stock or bend dimensions but retains pipe, outlet, welding and coating", () => {
  const noBends = {...db,items:db.items.filter(i => i.catalogId !== "отводы")};
  const f = elevationInsertionFittings(noBends,request);
  assert.ok(f.bendIssues.length > 0);
  const route = {deltaZMm:0,horizontalMm:100,radiusMm:0,endLengthMm:38,angleDeg:0,diagonalMm:0,horizontalPipeMm:62};
  const b = elevationInsertionBom(f,route,noBends);
  assert.deepEqual(b.issues,[]);
  assert.ok(b.price > 0);
  assert.deepEqual(b.parts.map(p => p.role),["horizontal-pipe","threadEnd","weld-straight","weld-threadEnd","painting","painting-thread"]);
  assert.equal(elevationInsertionBom({...f,issues:[...f.issues,"Неизвестен диаметр трубы"]},route,noBends).price,null);
});

test("available supplier 45° parts take preference; stainless collar with loose flange adds one terminal weld", () => {
  const blank = db.items.find(i => i.id === "отводы-001-r0015");
  const native = {...blank,id:"fixture:stainless-45",family:"Отводы AISI304",
    fields:[...blank.fields.filter(f => f.headerPath.at(-1) !== "Наименование"),
      {column:"test",headerPath:["Наименование"],value:"Отвод 45° AISI304"},
      {column:"test-radius",headerPath:["Радиус по оси, мм"],value:48}]};
  const catalog = {...db,items:[...db.items,native]};
  const f = elevationInsertionFittings(catalog,{...request,material:"aisi304",connection:"flanged"});
  assert.deepEqual(f.issues,[]);
  assert.equal(f.bend.componentId,native.id);
  assert.deepEqual(f.endPieces.map(p => p.role),["collar","looseFlange"]);
  assert.ok(f.endPieces[0].lengthMm > 0);
  assert.equal(f.endPieces[1].lengthMm,0);
  const rows = forRoute(f,250,-65,catalog).parts;
  assert.equal(rows.find(r => r.role === "bends").quantity,2);
  assert.ok(rows.some(r => r.role === "weld-collar") && rows.every(r => !r.role.startsWith("painting") && r.role !== "weld-looseFlange"));
});

test("an actual reducer uses eccentric suction or concentric discharge metal in the correct flow direction", () => {
  for (const side of ["suction","discharge"]) {
    const f = elevationInsertionFittings(db,{...request,branchDn:40,side});
    assert.deepEqual(f.issues,[]);
    const r = f.endPieces[0];
    assert.equal(r.role,"reducer");
    assert.equal(r.eccentric,side === "suction");
    assert.ok(r.lengthMm > 0 && r.outerDiameterMm > r.outletDiameterMm);
    assert.ok(forRoute(f,400,-65).parts.some(p => p.role === "weld-reducer"));
  }
});

test("steel DN32 uses the project-approved ready bore; catalogue 3D stainless DN80 uses the EN radius", () => {
  const flanged = {...request,connection:"flanged"};
  const f = elevationInsertionFittings(db,flanged);
  assert.deepEqual(f.issues,[]);
  assert.equal(f.endPieces[0].componentId,"st20-ready-bore:32-16");
  assert.equal(f.endLengthMm,10);
  assert.equal(f.minimumHorizontalPipeMm,8);
  const legacy = elevationInsertionFittings(db,flanged,5);
  assert.equal(legacy.endLengthMm,5);
  assert.equal(legacy.minimumHorizontalPipeMm,13);
  const short = elevationRoute(150,-65,48,f.endLengthMm);
  assert.equal(elevationInsertionBom(f,{...short,horizontalPipeMm:7},db).price,null);
  const oversized = elevationInsertionFittings(db,flanged,19);
  assert.ok(oversized.issues.some(issue => issue.includes("превышает толщину фланца 18 мм")));
  assert.equal(f.machining.length,0);
  const ss = elevationInsertionFittings(db,{...request,branchDn:80,valveDn:80,connection:"flanged",material:"aisi304"});
  assert.deepEqual(ss.issues,[]);
  assert.equal(ss.bendRadiusMm,114);
  assert.ok(forRoute(ss,500,110).price > 0);
});

test("reallocating ends/paint/shop work is idempotent and keeps the main, raw branch saddle and reserved pump", () => {
  const primary = {working:2,reserve:1,spacing:500,dn:80,pn:16,connection:"flanged",flow:30};
  const configuration = {type:"discharge",material:"st20",dn:100,pn:16,connection:"flanged",stationType:"utility",jockey:false,primary,secondary:null};
  const base = calculateCollector(configuration,db.collectorCatalog);
  const adjust = c => reallocateElevationCollectorTerminals(c,{1:2},configuration,{1:25});
  const adjusted = adjust(base), get = (c,role) => c.bom.find(p => p.role === role);
  assert.equal(get(adjusted,"branch1-weldFlange").quantity,1);
  for (const role of ["branch1-pipe","painting-branch1"]) near(get(base,role).quantity-get(adjusted,role).quantity,.025);
  assert.equal(adjusted.welds.find(w => w.role === "branch1").count,1);
  assert.deepEqual(adjusted.welds.find(w => w.role === "branch1-joint"),base.welds.find(w => w.role === "branch1-joint"));
  assert.deepEqual(adjusted,adjust(adjusted));
  assert.equal(get(base,"branch1-weldFlange").quantity,3);
  const extended = reallocateElevationCollectorTerminals(base,{},configuration,{1:-90});
  for (const role of ["branch1-pipe","painting-branch1"]) {
    near(get(extended,role).quantity-get(base,role).quantity,.09);
    near(get(extended,role).cost-get(base,role).cost,.09*get(base,role).unitPrice);
  }
  assert.deepEqual(extended,reallocateElevationCollectorTerminals(extended,{},configuration,{1:-90}));
  near(extended.subtotal-base.subtotal, .09*(get(base,"branch1-pipe").unitPrice+get(base,"painting-branch1").unitPrice));
});

test("a welded DN25 offset transfers the purchased thread to the ball valve and keeps only the actual plain stock on the routed branch", () => {
  const primary = {working:2,reserve:0,spacing:500,dn:80,pn:16,connection:"flanged",flow:60};
  for (const side of ["suction","discharge"]) {
    const config = {type:side,material:"st20",dn:125,pn:16,connection:"flanged",stationType:"fire",jockey:true,
      primary,secondary:{...primary,dn:25,working:1,reserve:1,spacing:400,flow:3,connection:"threaded"}};
    const base = calculateCollector(config,db.collectorCatalog);
    assert.equal(base.complete,true,base.warnings.join("\n"));
    const original = db.collectorCatalog.components.find(c=>c.id===base.bom.find(b=>b.role==="branch2-pipe").componentId);
    const fittings = elevationInsertionFittings(db,{...request,side,branchDn:25,valveDn:25,collectorCalculation:base});
    const insertion = forRoute(fittings,185,60);
    assert.deepEqual(insertion.issues,[]);
    assert.equal(insertion.parts.find(p=>p.role==="threadEnd").componentId,original.id);
    assert.equal(insertion.parts.filter(p=>p.role==="painting-thread").length,1);
    for (const count of [1,2]) {
      const cutMm = count * 32;
      const adjust = c=>reallocateElevationCollectorTerminals(c,{2:count},config,{}, {original,fittings,cutMm});
      const installed = adjust(base);
      assert.ok(installed.price>0);
      assert.equal(installed.bom.find(b=>b.role==="branch2-weld-stub").quantity,cutMm/1000);
      assert.equal(installed.bom.find(b=>b.componentId===original.id)?.quantity ?? 0,2-count);
      near(installed.bom.find(b=>b.role==="painting-branch2").quantity,((2-count)*original.lengthMm+cutMm)/1000);
      assert.deepEqual(installed,adjust(installed));
    }
  }
});

test("routing an extended eccentric outlet transfers only its own end and butt weld to the insertion", () => {
  const primary = {working:2,reserve:0,spacing:500,dn:80,pn:16,connection:"flanged",flow:60};
  const config = {type:"suction",eccentric:true,material:"st20",dn:125,pn:16,connection:"flanged",stationType:"fire",jockey:true,
    primary,secondary:{...primary,dn:25,working:1,reserve:1,spacing:400,flow:3,connection:"threaded"}};
  const base = calculateCollector(config,db.collectorCatalog);
  const get = (calc,role) => calc.bom.find(b=>b.role === role);
  const original = db.collectorCatalog.components.find(c=>c.id === get(base,"branch2-pipe").componentId);
  const fittings = elevationInsertionFittings(db,{...request,side:"suction",branchDn:25,valveDn:25,collectorCalculation:base});
  assert.equal(fittings.pipe.componentId,get(base,"branch2-extension").componentId);
  const insertion = forRoute(fittings,185,60);
  assert.equal(insertion.parts.find(r=>r.role==="threadEnd").componentId,original.id);
  assert.ok(insertion.parts.find(r=>r.role==="weld-threadEnd").cost > 0);
  for (const count of [1,2]) {
    const intact = 2-count, cutMm = 66.75*count;
    const adjust = c=>reallocateElevationCollectorTerminals(c,{2:count},config,{}, {original,fittings,cutMm});
    const installed = adjust(base);
    assert.deepEqual(installed,adjust(installed));
    near(get(installed,"branch2-extension")?.quantity ?? 0,intact*.067);
    near(get(installed,"branch2-weld-stub").quantity,cutMm/1000);
    near(get(installed,"branch2-pipe")?.quantity ?? 0,intact);
    near(get(installed,"painting-branch2").quantity,(intact*105+cutMm)/1000);
    const butt = installed.welds.find(w=>w.role==="branch2-thread-weld");
    assert.equal(butt?.count ?? 0,intact);
    near(butt?.lengthMm ?? 0,2*Math.PI*fittings.outerDiameterMm*intact);
    near(installed.welds.find(w=>w.role==="branch2-joint").lengthMm,2*1.4*Math.PI*fittings.outerDiameterMm);
    near(get(installed,"welding").cost,installed.welds.reduce((sum,w)=>sum+w.cost,0));
  }
});
