import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { loadTs } from "./load-ts.mjs";
const fixture = JSON.parse(await readFile(new URL("./fixtures/insertion-3d.json", import.meta.url), "utf8"));
const authUrl = new URL("../app/auth-server.ts", import.meta.url);
const replacements = { [authUrl.href]: (await readFile(authUrl,"utf8")).replace('import { env } from "cloudflare:workers";','const env = {};') };
const server = await loadTs(new URL("../app/component-insert-3d-server.ts", import.meta.url), replacements);
const core = await loadTs(new URL("../app/model-editor/insertion-template.ts", import.meta.url));
const model = await loadTs(new URL("../app/model-editor/model.ts", import.meta.url));
const validation = await loadTs(new URL("../app/model-editor/insertion-types.ts", import.meta.url));
const rendererUrl = new URL("../app/model-editor/insertion-renderer.ts", import.meta.url);
const renderer = await loadTs(rendererUrl, { [rendererUrl.href]: (await readFile(rendererUrl, "utf8")).replace('from "three"', `from ${JSON.stringify(import.meta.resolve("three"))}`) });
const build = (i, angle = 0, f = fixture) => server.insertion3d(f.rows[i], f.source, f.catalog, { id: "saved-insert-123", revision: 3 }, angle);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
const closeVec = (a, b) => a.forEach((n, i) => close(n, b[i]));
const partPose = (piece, point) => model.add(piece.position, model.rotate(point, piece.rotation));

test("restore a lost placed insert only for the saved revision, then reopen its production-format key",async()=>{
  const template=await build(1);
  assert.equal(template.geometryKey.length,43);
  const fresh=core.insertionComponent(template,"branch-1");
  const length=template.geometry.totalLengthMm;
  fresh.line={specPosition:"03.04",length,issues:[],fidelity:"parametric"};
  const old={...fresh,position:[12,16,875],rotation:[5,-32,90],locked:true,hidden:true,insertion:undefined,
    orphaned:true,sourceNote:"Повреждён или не поддерживается сохранённый шаблон вставки. Загрузите позицию из базы заново."};
  const saved={version:1,components:[old]},generated={version:1,components:[fresh]};
  const row={position:"03.04",equipmentId:fresh.equipmentId,insertionAssembly:{snapshot:{id:template.source.recordId,revision:2,identityKey:template.source.identityKey}}};
  assert.equal(model.recoverLostInsertions(saved,generated,[row]),saved);
  row.insertionAssembly.snapshot.revision=3;
  const result=model.recoverLostInsertions(saved,generated,[row]);
  const restored=result.components[0];
  assert.deepEqual([restored.position,restored.rotation,restored.hidden,restored.locked],[old.position,old.rotation,true,true]);
  assert.equal(restored.insertion.template,template);
  assert.equal(model.recoverLostInsertions(result,generated,[row]),result);
  assert.ok(validation.parseInsertionTemplate({...template,geometryKey:"f".repeat(64)}));
  assert.equal(validation.parseInsertionTemplate({...template,geometryKey:template.geometryKey+"!"}),null);
});

test("real DN125–65 PN25 uses 127 mm reducer, 137 mm finished length and 5 mm seats without pipe extensions", async () => {
  const t = await build(0), g = t.geometry;
  assert.equal(t.status, "layout"); assert.ok(validation.parseInsertionTemplate(t));
  assert.equal(g.baseLengthMm, 127); assert.equal(g.totalLengthMm, 137);
  assert.equal(g.pieces.length, 3); assert.equal(g.pieces[0].shape.outerMm, 139.7);
  assert.equal(g.pieces.find(p => p.id === "right").shape.boltHoles, 8);
  closeVec(g.ports[0].point, [0, 0, 0]); closeVec(g.ports[1].point, [137, 0, 0]);
  closeVec(g.ports[0].axis, [-1, 0, 0]); closeVec(g.ports[1].axis, [1, 0, 0]);
  for (const joint of g.joints) {
    const a = g.pieces.find(p => p.id === joint.a.piece), b = g.pieces.find(p => p.id === joint.b.piece);
    const ap = a.ports.find(p => p.id === joint.a.port), bp = b.ports.find(p => p.id === joint.b.port);
    closeVec(partPose(a, ap.point), partPose(b, bp.point));
    closeVec(model.rotate(ap.axis, a.rotation), model.rotate(bp.axis, b.rotation).map(n => -n));
  }
  assert.equal(g.pieces.find(p => p.id === "left").shape.lengthMm - 5, 21);
});

test("reducer 3D preparation and reopening reject an axial length inconsistent with the base", async () => {
  const changed = structuredClone(fixture.rows[0]);
  changed.baseLengthMm = changed.configuration.baseLengthMm = 1;
  changed.totalLengthMm = 1 + changed.configuration.axialLeftMm + changed.configuration.axialRightMm;
  await assert.rejects(server.insertion3d(changed, fixture.source, fixture.catalog, null, 0), /Длина перехода.*не совпадает/);

  const saved = await build(0);
  saved.geometry.pieces.find(piece => piece.id === "base").shape.lengthMm = 1;
  assert.equal(validation.parseInsertionTemplate(saved), null);
});

test("saved reducers retain their mounting geometry when the same part gains straight-end measurements", async () => {
  const { insertPartIdentity } = await loadTs(new URL("../app/component-insert-calculations.ts", import.meta.url));
  for (const index of [0, 2]) {
    const data = structuredClone(fixture), row = data.rows[index];
    const id = row.bom.find(part => part.role === "base").componentId;
    const base = data.catalog.parts.find(part => part.id === id);
    const original = await build(index, 0, data);
    base.cylindricalLengthLargeMm = 11;
    base.cylindricalLengthSmallMm = 10;
    const restored = await build(index, 0, data);
    assert.deepEqual(restored.geometry, original.geometry);
    assert.equal(restored.source.identityKey, original.source.identityKey);

    row.configuration.base = insertPartIdentity({ ...base, cylindricalLengthSmallMm: null });
    assert.deepEqual((await build(index, 0, data)).geometry, original.geometry);
    base.cylindricalLengthLargeMm += 1;
    await assert.rejects(build(index, 0, data));
    base.cylindricalLengthLargeMm -= 1;
    base.wallThickness += 1;
    await assert.rejects(build(index, 0, data));
    base.wallThickness -= 1;
    base.id = "different-reducer";
    await assert.rejects(build(index, 0, data));
  }
});

test("legacy collar assembly retains auxiliary loose flanges without changing its saved price/length", async () => {
  const t = await build(1), g = t.geometry;
  assert.equal(g.baseLengthMm, 130); assert.equal(g.totalLengthMm, 186);
  const collars = g.pieces.filter(p => p.id === "left" || p.id === "right");
  assert.ok(collars.every(p => p.fidelity === "cad"));
  assert.equal(g.pieces.filter(p => p.auxiliary).length, 2);
  assert.equal(t.source.price, fixture.rows[1].price);
  assert.ok(g.joints.every(j => j.kind === "butt"));
  closeVec(g.pieces.find(p => p.id === "left-loose").position, [3, 0, 0]);
  // Native collar X=L is the lip; it is correctly mapped to the external plane.
  const c = collars[0], shape = c.shape;
  closeVec(model.add(shape.modelPosition, model.rotate([28, 0, 0], shape.modelRotation)), [0, 0, 0]);
  closeVec(c.ports[1].point, [28, 0, 0]);
});

test("included loose flanges use the exact BOM parts in 3D without duplicate pieces or extra length",async()=>{
  const {insertPartIdentity}=await loadTs(new URL("../app/component-insert-calculations.ts",import.meta.url));
  const original=await build(1),updated=structuredClone(fixture),row=updated.rows[1];
  for(const side of ["left","right"]){
    const piece=original.geometry.pieces.find(piece=>piece.id===`${side}-loose`),part=updated.catalog.parts.find(part=>part.id===piece.componentId);
    assert(part);
    row.configuration[side].looseFlange=insertPartIdentity(part);
    row.bom.push({role:`${side}-looseFlange`,componentId:part.id,kind:"looseFlange",name:part.name,quantity:1,unit:"шт.",unitPrice:part.price,cost:part.price,source:part.source});
  }
  row.price=row.bom.reduce((sum,part)=>sum+part.cost,0);row.identityKey=`insert:v1:${JSON.stringify(row.configuration)}`;
  const current=await build(1,0,updated),flanges=current.geometry.pieces.filter(piece=>piece.id.endsWith("-loose"));
  assert.equal(flanges.length,2);assert(flanges.every(piece=>!piece.auxiliary));
  assert.equal(current.geometry.pieces.length,original.geometry.pieces.length);
  assert.equal(current.geometry.totalLengthMm,original.geometry.totalLengthMm);
  for(const piece of flanges){
    assert.equal(piece.componentId,row.bom.find(part=>part.role===piece.id.replace("-loose","-looseFlange")).componentId);
    closeVec(piece.position,original.geometry.pieces.find(part=>part.id===piece.id).position);
  }
  const changed=updated.catalog.parts.find(part=>part.id===flanges[0].componentId);changed.thicknessMm+=1;
  const invalid=await build(1,0,updated);
  assert(invalid.geometry.pieces.filter(piece=>piece.id.endsWith("-loose")).length<2,"a changed flange cannot be silently replaced");
});

test("eccentricity rotates while sensor stays upward at base midpoint; cap occupies its provisional thread port", async () => {
  const t = await build(2, 90), g = t.geometry;
  closeVec(g.ports[1].point, [137, -31.8, 0]);
  const nipple = g.pieces.find(p => p.id === "sensor-nipple"), sensor = g.ports.find(p => p.id === "sensor");
  close(nipple.position[0], 5 + 127 / 2); close(nipple.position[1], -15.9);
  closeVec(model.rotate([1, 0, 0], nipple.rotation), [0, 0, 1]);
  closeVec(sensor.axis, [0, 0, 1]); close(sensor.point[2] - nipple.position[2], 60);
  assert.equal(sensor.occupiedBy, "sensor-plug"); assert.equal(sensor.thread, '1/2"'); assert.ok(sensor.provisional);
  assert.equal(g.pieces.find(p => p.id === "sensor-plug").shape.kind, "marker");
  assert.equal(t.status, "incomplete"); assert.ok(t.issues.some(s => s.includes("глубины навинчивания")));
  assert.ok(t.warnings.some(s => s.includes("25 бар")));
});

test("eccentric default has a level top, lower slope, matching joints and the same opaque material as a pipe", async () => {
  const t = await build(2), body = t.geometry.pieces.find(p => p.id === "base"), s = body.shape;
  close(s.offset[2] + s.smallOuterMm / 2, s.outerMm / 2);
  assert.ok(s.offset[2] - s.smallOuterMm / 2 > -s.outerMm / 2);
  closeVec(t.geometry.ports.find(p => p.id === "right").point, [137, 0, 31.8]);
  for (const joint of t.geometry.joints) {
    const a = t.geometry.pieces.find(p => p.id === joint.a.piece), b = t.geometry.pieces.find(p => p.id === joint.b.piece);
    closeVec(partPose(a, a.ports.find(p => p.id === joint.a.port).point), partPose(b, b.ports.find(p => p.id === joint.b.port).point));
  }
  const reducer = renderer.pieceObject(body), pipe = renderer.pieceObject({ ...body, shape:{kind:"tube",lengthMm:127,outerMm:139.7,innerMm:119.7}, fidelity:"parametric" });
  try {
    const mesh = reducer.children[0], pipeMat = pipe.children[0].material;
    for (const key of ["roughness", "metalness", "opacity", "transparent"]) assert.equal(mesh.material[key], pipeMat[key]);
    assert.equal(mesh.material.color.getHex(), pipeMat.color.getHex());
    assert.equal(mesh.material.opacity, 1);
    const positions = mesh.geometry.getAttribute("position");
    const top = start => Math.max(...Array.from({length:64}, (_,i) => positions.getZ(start+i)));
    assert.ok(Math.abs(top(0)-top(64)) < 1e-5); // Test the actual rendered mesh, not only the descriptor.
    assert.equal(body.fidelity,"outline"); assert.ok(t.warnings.some(w => /точной CAD-модели нет/.test(w)));
  } finally { renderer.disposeInsertionObject(reducer); renderer.disposeInsertionObject(pipe); }
});

test("whole component transforms all connections and survives project normalization with database link and warnings", async () => {
  const t = await build(2), c = core.insertionComponent(t, "insert-test"); c.position = [100, 200, 300]; c.rotation = [0, 0, 90]; c.insertion.hiddenPieceIds = ["sensor-plug"];
  const assembly = { version: 1, sourceFingerprint: "test", components: [c] };
  closeVec(model.portPoint(assembly, { componentId: c.id, portId: "right" }), [100, 337, 331.8]);
  closeVec(model.portAxis(assembly, { componentId: c.id, portId: "right" }), [0, 1, 0]);
  const saved = model.normalizeEditor(JSON.parse(JSON.stringify({ ...model.emptyEditor(), assembly, selectedId: c.id })));
  assert.deepEqual(saved.assembly.components[0].insertion, c.insertion);
  assert.equal(saved.assembly.components[0].equipmentId, "calculated-insertion:saved-insert-123");
  assert.equal(saved.assembly.components[0].ports.find(p => p.id === "sensor").occupiedBy, "sensor-plug");
});

test("geometry cache ignores price/name/revision, invalidates physical geometry and clones resources safely", async () => {
  const a = await build(0), f = structuredClone(fixture);
  f.rows[0].price += 100; f.rows[0].name += " новое название"; f.catalog.parts.forEach(p => { p.price = 42; });
  const b = await server.insertion3d(f.rows[0], f.source, f.catalog, { id: "saved-insert-123", revision: 4 }, 0);
  assert.equal(a.geometryKey, b.geometryKey); assert.notEqual(a.source.price, b.source.price);
  assert.notEqual((await build(2, 0)).geometryKey, (await build(2, 180)).geometryKey);
  const cache = new renderer.InsertionRenderCache(), x = cache.get(core.insertionComponent(a, "a")), y = cache.get(core.insertionComponent(b, "b"));
  assert.equal(cache.builds, 1); assert.notEqual(x.children[0].children[0].geometry, y.children[0].children[0].geometry);
  renderer.disposeInsertionObject(x); assert.ok(y.children[0].children[0].geometry.getAttribute("position").count > 0);
  cache.get(core.insertionComponent(await build(2), "c")); assert.equal(cache.builds, 2);
  renderer.disposeInsertionObject(y); cache.dispose();
});

test("matching reducer CAD is reused; changed dimensions never select an incompatible model", async () => {
  const t = await build(3); assert.equal(t.geometry.pieces[0].fidelity, "cad");
  closeVec(model.rotate([0, 0, 76], t.geometry.pieces[0].shape.modelRotation), [76, 0, 0]);
  const catalog = structuredClone(fixture.catalog), part = catalog.parts.find(p => p.id === "переходы-005-r0365"); part.wallThickness = 5;
  const context = server.insertionGeometryContext(fixture.source, catalog);
  assert.equal(context.models[part.id], undefined);
  assert.throws(() => core.prepareInsertionTemplate(fixture.rows[3], context), /Нет|Нельзя/);
  const missing = server.insertionGeometryContext(fixture.source, fixture.catalog); missing.models = {};
  const fallback = core.prepareInsertionTemplate(fixture.rows[3], missing);
  assert.equal(fallback.geometry.pieces[0].fidelity, "outline"); assert.ok(fallback.warnings.some(s => s.includes("точной CAD-модели нет")));
});

test("independent end executions remain distinct and missing dimensions are explicit", async () => {
  const t = await build(4);
  assert.equal(t.geometry.ports[0].connection, "collar"); assert.equal(t.geometry.ports[1].connection, "flanged");
  assert.equal(t.geometry.ports[0].dn, 100); assert.equal(t.geometry.ports[1].dn, 100);
  const context = server.insertionGeometryContext(fixture.source, fixture.catalog); delete context.flanges["newkey-din2503:NK-FDh125-4"];
  const partial = core.prepareInsertionTemplate(fixture.rows[0], context); assert.equal(partial.status, "incomplete"); assert.ok(partial.issues.some(s => s.includes("не хватает размеров")));
});

test("tank insertion preview uses a calculated straight body and a side-facing free G1 outlet", async () => {
  const { generateInsertCalculations } = await loadTs(new URL("../app/component-insert-calculations.ts", import.meta.url));
  const { makeInsertCatalog } = await loadTs(new URL("../app/component-insert-catalog.ts", import.meta.url));
  const source = JSON.parse(await readFile(new URL("../public/binding-components.json", import.meta.url), "utf8"));
  const catalog = makeInsertCatalog(source);
  const input = {dnFrom: 50, dnTo: 100, materials: ["aisi304"], withSensorNipple: true, includeEccentric: true};
  const rows = generateInsertCalculations(input, catalog);
  assert.ok(rows.filter(r => r.withSensorNipple).every(r => r.geometry === "straight" && r.dnSmall === r.dnLarge));
  const row = rows.find(r => r.complete && r.dnLarge === 100 && r.withSensorNipple);
  assert.ok(row);
  const nipple = catalog.parts.find(p => p.id === row.bom.find(b => b.role === "sensor-nipple")?.componentId);
  assert.equal(nipple.dn,25);
  const template = await server.insertion3d(row, source, catalog, null, 0), {geometry:g}=template;
  const port=g.ports.find(p=>p.purpose==="tank"), piece=g.pieces.find(p=>p.id==="sensor-nipple");
  assert.ok(validation.parseInsertionTemplate(template));
  assert.equal(g.kind,"straight");assert.equal(g.ports[0].dn,100);assert.equal(g.ports[1].dn,100);
  assert.equal(port.dn,25);assert.equal(port.thread,"G1");assert.equal(port.gender,"male");
  assert.equal(port.occupiedBy,undefined);assert.ok(!g.pieces.some(p=>p.id==="sensor-plug"));
  close(piece.shape.lengthMm,nipple.lengthMm);close(piece.shape.thread.pitchMm,25.4/11);
  closeVec(partPose(piece,piece.ports[0].point),port.point);
  closeVec(model.rotate([1,0,0],piece.rotation),[0,1,0]);closeVec(port.axis,[0,1,0]);
  assert.ok(g.bounds[4]>=port.point[1]);
  nipple.lengthMm = null;
  delete nipple.dimensionSources.lengthMm;
  const fallbackRow = generateInsertCalculations(input, catalog).find(r => r.dnLarge === row.dnLarge && r.pn === row.pn &&
    r.leftConnection === row.leftConnection && r.rightConnection === row.rightConnection);
  assert.ok(fallbackRow.complete);
  assert.equal(fallbackRow.price, row.price);
  assert.equal(fallbackRow.totalLengthMm, row.totalLengthMm);
  const dimension = fallbackRow.dimensions.find(d => d.name === "Компоновочная длина бокового сгона");
  assert.equal(dimension.value,60); assert.match(dimension.source,/DN15/);
  const fallback = await server.insertion3d(fallbackRow, source, catalog, null, 0);
  const fallbackPiece = fallback.geometry.pieces.find(p => p.id === "sensor-nipple");
  close(fallbackPiece.shape.lengthMm,60);
  closeVec(partPose(fallbackPiece,fallbackPiece.ports[0].point),fallback.geometry.ports.find(p => p.purpose === "tank").point);
});

test("a centred DN25 takeoff opens only the near wall, fits its full stock length and has one priced weld", async () => {
  const { makeInsertCatalog } = await loadTs(new URL("../app/component-insert-catalog.ts", import.meta.url));
  const { generateInsertCalculations } = await loadTs(new URL("../app/component-insert-calculations.ts", import.meta.url));
  const source = JSON.parse(await readFile(new URL("../public/component-insert-source.json", import.meta.url), "utf8"));
  const catalog = makeInsertCatalog(source);
  for (const dn of [25, 50]) {
    const rows = generateInsertCalculations({
      dnFrom: dn, dnTo: dn, materials: ["st20"], withSensorNipple: true, includeEccentric: false,
    }, catalog);
    const rightEnd = dn === 25 ? "threaded" : "flanged";
    const row = rows.find(r => r.complete && r.pn === 16 && r.leftConnection === "threaded" && r.rightConnection === rightEnd);
    assert.ok(row);
    const template = await server.insertion3d(row, source, catalog, null, 0);
    const { pieces, ports, joints } = template.geometry;
    const body = pieces.find(p => p.id === "base"), nipple = pieces.find(p => p.id === "sensor-nipple");
    const radius = body.shape.outerMm / 2, bore = nipple.shape.innerMm, outer = nipple.shape.outerMm;
    const center = body.position[0] + body.shape.lengthMm / 2, blank = nipple.shape.lengthMm;
    const start = Math.sqrt(radius ** 2 - (outer / 2) ** 2), end = start + blank;
    const socket = ports.find(p => p.purpose === "tank");
    closeVec(nipple.position, [center, start, 0]);
    closeVec(socket.point, [center, end, 0]);
    closeVec(partPose(nipple, nipple.ports.find(p => p.id === "thread").point), socket.point);
    closeVec(partPose(nipple, nipple.ports.find(p => p.id === "saddle").point),
      partPose(body, body.ports.find(p => p.id === "tank-weld").point));
    assert.equal(joints.filter(j => j.kind === "saddle" && j.confirmed).length, 1);
    assert.deepEqual(row.bom.filter(p => p.role === "sensor-nipple").map(p => p.quantity), [1]);
    const welds = row.welds.filter(w => w.role === "sensor-weld");
    assert.equal(welds.length, 1);
    assert.ok(welds[0].cost > 0);
    close(welds[0].lengthMm, Math.PI * outer);
    const dimension = name => row.dimensions.find(d => d.name === name).value;
    close(dimension("Ось бокового сгона от торца основной трубы"), body.shape.lengthMm / 2);
    close(dimension("Диаметр отверстия в стенке под сгон DN25"), bore);
    close(dimension("Вылет сгона после седловой подрезки"), end - radius);

    const cache = new renderer.InsertionRenderCache(), object = cache.get(core.insertionComponent(template, "tee"));
    object.updateMatrixWorld(true);
    const mainMesh = object.children.find(o => o.userData.pieceId === "base").children[0];
    const hitY = x => new THREE.Raycaster(new THREE.Vector3(x, end + 2, 0), new THREE.Vector3(0, -1, 0))
      .intersectObject(mainMesh, false)[0]?.point.y;
    close(hitY(center), -body.shape.innerMm / 2);
    close(hitY(center + bore / 2 + 0.2), radius);
    assert.ok(object.children.find(o => o.userData.pieceId === "sensor-nipple").children.some(o => o.isLineLoop));
    renderer.disposeInsertionObject(object);
    cache.dispose();

    // An already placed side outlet retains its ID and occupation when the old flat-ended template is reopened.
    const legacy = structuredClone(template), g = legacy.geometry;
    g.ruleVersion = 4;
    g.joints = g.joints.filter(j => j.kind !== "saddle");
    for (const piece of g.pieces) piece.ports = piece.ports.filter(p => p.id !== "tank-weld" && p.id !== "saddle");
    g.pieces.find(p => p.id === "sensor-nipple").position[1] = radius;
    const tank = g.ports.find(p => p.id === "tank");
    tank.point[1] = radius + blank;
    tank.occupiedBy = "tank";
    const restored = validation.parseInsertionTemplate(legacy);
    assert.ok(restored);
    assert.notEqual(restored.geometryKey, legacy.geometryKey);
    const restoredPort = restored.geometry.ports.find(p => p.id === "tank");
    closeVec(restoredPort.point, socket.point);
    assert.equal(restoredPort.occupiedBy, "tank");
    assert.deepEqual(validation.parseInsertionTemplate(restored), restored);
  }
});

test("an extended threaded tank insert keeps the stock nipple, flange seat and free side port in its saved 3D geometry", async () => {
  const { makeInsertCatalog } = await loadTs(new URL("../app/component-insert-catalog.ts", import.meta.url));
  const { generateInsertCalculations } = await loadTs(new URL("../app/component-insert-calculations.ts", import.meta.url));
  const { cadContents } = await loadTs(new URL("../app/cad-export.ts", import.meta.url));
  const source = JSON.parse(await readFile(new URL("../public/component-insert-source.json", import.meta.url), "utf8"));
  const catalog = makeInsertCatalog(source);
  const rows = generateInsertCalculations({ dnFrom: 32, dnTo: 50, withSensorNipple: true, materials: ["st20"], includeEccentric: false }, catalog);
  const flanged = rows.filter(row => row.pn === 16 && row.leftConnection === "threaded" && row.rightConnection === "flanged");
  assert.deepEqual(flanged.map(row => row.dnLarge).sort((a, b) => a - b), [32, 40, 50]);
  for (const row of flanged) {
    assert.ok(row.complete, row.warnings.join(" "));
    const template = await server.insertion3d(row, source, catalog, null, 0);
    assert.equal(template.status, "layout", template.issues.join(" "));
    assert.ok(validation.parseInsertionTemplate(JSON.parse(JSON.stringify(template))));
    const { pieces, ports, baseLengthMm, totalLengthMm } = template.geometry;
    assert.equal(totalLengthMm, row.totalLengthMm);
    assert.equal(baseLengthMm, row.baseLengthMm);
    const stub = pieces.find(piece => piece.id === "left");
    const pipe = pieces.find(piece => piece.id === "base");
    const flange = pieces.find(piece => piece.id === "right");
    const branch = pieces.find(piece => piece.id === "sensor-nipple");
    assert.equal(stub.shape.lengthMm, catalog.parts.find(part => part.id === stub.componentId).lengthMm);
    assert.equal(pipe.shape.lengthMm, baseLengthMm);
    closeVec(ports.find(port => port.id === "left").point, [0, 0, 0]);
    closeVec(ports.find(port => port.id === "right").point, [totalLengthMm, 0, 0]);
    const outlet = ports.find(port => port.purpose === "tank");
    closeVec(outlet.axis, [0, 1, 0]);
    close(outlet.point[0], stub.shape.lengthMm + baseLengthMm / 2);
    closeVec(outlet.point, partPose(branch, [branch.shape.lengthMm, 0, 0]));
    assert.ok(outlet.point[0] - branch.shape.outerMm / 2 > stub.shape.lengthMm);
    assert.ok(outlet.point[0] + branch.shape.outerMm / 2 < totalLengthMm - flange.shape.lengthMm);
    const { instances } = cadContents({ components: [core.insertionComponent(template, "extended-insert")] });
    assert.deepEqual(new Set(instances.map(instance => instance.pieceId)), new Set(["base", "left", "right", "sensor-nipple"]));
  }
});

test("PN16 tank nipples yield a complete PN25 layout and four exportable CAD parts", async () => {
  const { makeInsertCatalog } = await loadTs(new URL("../app/component-insert-catalog.ts", import.meta.url));
  const { generateInsertCalculations } = await loadTs(new URL("../app/component-insert-calculations.ts", import.meta.url));
  const { cadContents, cadTransform } = await loadTs(new URL("../app/cad-export.ts", import.meta.url));
  const source = JSON.parse(await readFile(new URL("../public/component-insert-source.json", import.meta.url), "utf8"));
  const catalog = makeInsertCatalog(source);
  for (const [material, dn] of [["st20", 250], ["aisi304", 150], ["aisi304", 250]]) {
    const rows = generateInsertCalculations({dnFrom: dn, dnTo: dn, materials: [material], withSensorNipple: true, includeEccentric: false}, catalog);
    const row = rows.find(r => r.pn === 25 && r.leftConnection === "flanged" && r.rightConnection === "flanged");
    assert.ok(row?.complete && row.price > 0);
    const part = catalog.parts.find(p => p.id === row.bom.find(b => b.role === "sensor-nipple").componentId);
    assert.equal(part.pn, 16);
    const template = await server.insertion3d(row, source, catalog, null, 0);
    assert.equal(template.status, "layout", template.issues.join("; "));
    assert.deepEqual(template.issues, []);
    assert.ok(template.warnings.some(note => note.includes("Проверьте PN")));
    assert.ok(validation.parseInsertionTemplate(template));
    assert.equal(template.geometry.totalLengthMm, row.totalLengthMm);
    const branch = template.geometry.pieces.find(p => p.id === "sensor-nipple");
    const outlet = template.geometry.ports.find(p => p.purpose === "tank");
    assert.match(outlet.source, /Каталожное исполнение сгона PN16/);
    assert.deepEqual(template.geometry.ports.filter(p => p.purpose === "connection").map(p => p.pn), [25, 25]);
    closeVec(outlet.axis, [0, 1, 0]);
    closeVec(outlet.point, partPose(branch, [part.lengthMm, 0, 0]));
    const component = core.insertionComponent(template, "pump-insert");
    const { instances } = cadContents({components: [component]});
    assert.deepEqual(instances.map(i => i.geometry.kind), ["collector-main", "flange", "flange", "collector-branch"]);
    const main = instances.find(i => i.pieceId === "base");
    const exported = instances.find(i => i.pieceId === "sensor-nipple");
    assert.equal(exported.equipmentId, part.id);
    assert.equal(exported.geometry.branch.thread.designation, "G1");
    assert.equal(exported.geometry.branch.blankLengthMm, part.lengthMm);
    assert.deepEqual(main.geometry.branches, [exported.geometry.branch]);
    assert.deepEqual(exported.geometry.branch.origin, [0,0,0]);
    const pipe = template.geometry.pieces.find(p => p.id === "base");
    assert.deepEqual(exported.transform, cadTransform(component,{position:[pipe.position[0]+pipe.shape.lengthMm/2,0,0],rotation:[0,0,0]}));
    assert.deepEqual(main.transform, exported.transform);
  }
});

test("ports reject occupied/incompatible connections, and project parser rejects unsafe geometry", async () => {
  const t = await build(2), a = t.geometry.ports[0], b = structuredClone(a); b.axis = [1, 0, 0];
  assert.deepEqual(core.connectionCompatibility(a, b), []);
  b.dn = 50; assert.ok(core.connectionCompatibility(a, b).includes("Разные DN"));
  const sensor = t.geometry.ports[2]; assert.ok(core.connectionCompatibility(sensor, sensor).includes("Подключение занято"));
  const bad = await build(1); bad.geometry.pieces[1].shape.meshUrl = "https://example.test/private.stl";
  assert.equal(validation.parseInsertionTemplate(bad), null);
  const nonfinite = await build(0); nonfinite.geometry.ports[0].point[0] = NaN; assert.equal(validation.parseInsertionTemplate(nonfinite), null);
  const ring = await build(0); ring.geometry.pieces[1].shape.innerMm = 500; assert.equal(validation.parseInsertionTemplate(ring), null);
});

test("60 mm sensor nipple has a closed hollow helical mesh for both materials and survives project reload", async()=>{
  for(const material of ["aisi304","st20"]){
    const f=JSON.parse(JSON.stringify(fixture).replaceAll("aisi304",material));
    const before=JSON.stringify(f.rows[2]),t=await build(2,0,f);
    assert.equal(JSON.stringify(f.rows[2]),before,"geometry must not mutate engineering calculation");
    const piece=t.geometry.pieces.find(p=>p.id==="sensor-nipple"),s=piece.shape;
    assert.equal(s.lengthMm,60);assert.equal(s.thread.lengthMm,18);close(s.thread.pitchMm,25.4/14);
    assert.ok(s.thread.depthMm<(s.outerMm-s.innerMm)/2);
    assert.equal(t.source.price,f.rows[2].price);assert.equal(t.geometry.totalLengthMm,f.rows[2].totalLengthMm);
    const loaded=validation.parseInsertionTemplate(JSON.parse(JSON.stringify(t)));assert.deepEqual(loaded.geometry,t.geometry);
    const cap=t.geometry.pieces.find(p=>p.id==="sensor-plug"),port=piece.ports[0];
    closeVec(partPose(piece,port.point),cap.position);
    assert.equal(port.thread,'1/2"');assert.equal(port.gender,"male");
    const object=renderer.pieceObject(piece),mesh=object.children.find(c=>c.isMesh),g=mesh.geometry;
    try{
      g.computeBoundingBox();close(g.boundingBox.min.x,0);close(g.boundingBox.max.x,60);
      const positions=g.getAttribute("position"),index=g.index.array,edges=new Map();
      let groove=false;
      for(let i=0;i<positions.count;i++){
        const x=positions.getX(i),r=Math.hypot(positions.getY(i),positions.getZ(i));
        assert.ok(r>=s.innerMm/2-1e-5 && r<=s.outerMm/2+1e-5);
        if(x>42&&x<60&&r<s.outerMm/2-.1&&r>s.innerMm/2+.1)groove=true;
      }
      assert.ok(groove,"actual mesh contains thread grooves, not just metadata");
      for(let i=0;i<index.length;i+=3)for(let j=0;j<3;j++){
        const a=index[i+j],b=index[i+(j+1)%3],k=[Math.min(a,b),Math.max(a,b)].join('/'),v=edges.get(k)??[0,0];
        v[0]++;v[1]+=a<b?1:-1;edges.set(k,v);
      }
      assert.ok([...edges.values()].every(([count,balance])=>count===2&&balance===0),"closed consistently oriented hollow body");
    }finally{renderer.disposeInsertionObject(object);}
    const old=structuredClone(t);old.geometry.ruleVersion=3;delete old.geometry.pieces.find(p=>p.id==="sensor-nipple").shape.thread;
    old.geometry.pieces.find(p=>p.id==="sensor-nipple").shape.lengthMm=110;
    assert.notEqual(core.insertionGeometrySignature(old),core.insertionGeometrySignature(t),"old cached geometry must not be reused");
  }
});

test("saved thread descriptors reject unbounded tessellation and wall penetration",async()=>{
  const t=await build(2);
  const {parseLineShape}=await loadTs(new URL('../app/model-editor/line-types.ts',import.meta.url));
  for(const patch of [{pitchMm:0},{pitchMm:0.00001},{depthMm:99},{lengthMm:61},{pitchMm:NaN}]){
    const bad=structuredClone(t),s=bad.geometry.pieces.find(p=>p.id==='sensor-nipple').shape;
    Object.assign(s.thread,patch);assert.equal(validation.parseInsertionTemplate(bad),null);assert.equal(parseLineShape(s),undefined);
  }
});
