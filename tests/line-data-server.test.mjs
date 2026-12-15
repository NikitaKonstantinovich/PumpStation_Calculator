import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { loadTs } from "./load-ts.mjs";
globalThis.__PSC_RELEASE_PROFILE__ = "full";
const sqlite = new DatabaseSync(":memory:");
sqlite.exec("PRAGMA foreign_keys=ON");
for (const file of (await readdir(new URL("../drizzle/",import.meta.url))).filter(f => f.endsWith(".sql")).sort()) sqlite.exec(await readFile(new URL(`../drizzle/${file}`,import.meta.url),"utf8"));
class Statement {
  constructor(sql, values = []) { this.sql = sql; this.values = values; }
  bind(...v) { return new Statement(this.sql,v); }
  async first() { return sqlite.prepare(this.sql).get(...this.values) ?? null; }
  async all() { return {success:true,results:sqlite.prepare(this.sql).all(...this.values)}; }
  async run() { return this.all(); }
}
globalThis.__lineServer = { DB: { prepare: sql => new Statement(sql), async batch(statements) {
  sqlite.exec("BEGIN"); try { const results = []; for (const s of statements) results.push(await s.run()); sqlite.exec("COMMIT"); return results; } catch (error) { sqlite.exec("ROLLBACK"); throw error; }
} }, source: JSON.parse(await readFile(new URL("../public/component-insert-source.json",import.meta.url),"utf8")) };
const {makeInsertCatalog} = await loadTs(new URL("../app/component-insert-catalog.ts",import.meta.url));
globalThis.__lineServer.catalog = makeInsertCatalog(globalThis.__lineServer.source);
const authUrl = new URL("../app/auth-server.ts",import.meta.url), sourceUrl = new URL("../app/component-insert-catalog-server.ts",import.meta.url);
const replacements = { [authUrl.href]: (await readFile(authUrl,"utf8")).replace('import { env } from "cloudflare:workers";', 'const env = globalThis.__lineServer;'),
  [sourceUrl.href]: 'export const currentInsertSource=async()=>globalThis.__lineServer.source; export const currentInsertCatalog=async()=>globalThis.__lineServer.catalog;' };
const auth = await loadTs(authUrl,replacements), api = await loadTs(new URL("../app/api/model-line-data/route.ts",import.meta.url),replacements);
sqlite.prepare("INSERT INTO users(id,email,name,password_hash,email_verified_at,role,access_level) VALUES(?,?,?,?,CURRENT_TIMESTAMP,?,?)").run("line-user","line@example.test","Geometry test","not-used","user","pro");
const token = await auth.createSession("line-user");
const request = (ids, session = token, headers = {}) => new Request("http://localhost/api/model-line-data",{method:"POST",headers:{"Content-Type":"application/json",...(session?{Cookie:`ps_session=${session}`} : {}),...headers},body:JSON.stringify({ids})});

test("geometry endpoint is read-only, authenticated, full-only and does not require calculator admin", async () => {
  assert.equal((await api.POST(request([],null))).status,401);
  for (const level of ["base", "plus"]) {
    sqlite.prepare("UPDATE users SET access_level=? WHERE id='line-user'").run(level);
    assert.equal((await api.POST(request([]))).status,403);
  }
  sqlite.prepare("UPDATE users SET access_level='pro' WHERE id='line-user'").run();
  assert.equal((await api.POST(request([],token,{Origin:"https://unrelated.test"}))).status,403);
  assert.equal((await api.POST(request([null]))).status,400);
  const before = sqlite.prepare("SELECT COUNT(*) n FROM component_insertions").get().n;
  const response = await api.POST(request(["прокладки-001-r0009","прокладки-001-r0009","missing-equipment"]));
  assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"no-store");
  const data = await response.json(); assert.equal(data.version,1);assert.equal(Object.keys(data.items).length,1);assert.equal(data.issues.length,1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM component_insertions").get().n,before);
});

test("line geometry includes published M12 stock used by the pump flange specification", async () => {
  const { readFrameCatalog } = await loadTs(new URL("../app/frame-calculation/catalog-store-server.ts", import.meta.url), replacements);
  const current = await readFrameCatalog();
  const source = JSON.parse(await readFile(new URL("../data/frame-fasteners-import.json", import.meta.url), "utf8"));
  const bolt = source.items.find(item => item.id === "frame-hardware-bolt-m12-55");
  const published = "line-test-m12";
  sqlite.prepare("INSERT INTO frame_catalog_versions(id,payload,author) VALUES(?,?,?)")
    .run(published, JSON.stringify([bolt]), "test");
  const setVersion = sqlite.prepare("UPDATE frame_catalog_state SET version=?,revision=? WHERE id=1");
  try {
    const before = await (await api.POST(request([bolt.id]))).json();
    setVersion.run(published, current.revision + 1);
    const response = await api.POST(request([bolt.id]));
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data.issues, []);
    assert.ok(data.items[bolt.id]);
    assert.deepEqual(data.fasteners.items.filter(item => item.id === bolt.id).map(item => [item.kind, item.diameter, item.length]),
      [["bolt", 12, 55]]);
    assert.notEqual(data.revision, before.revision);
  } finally {
    setVersion.run(current.version, current.revision);
  }
});

test("geometry endpoint serves real pipe wall data without inventing cut length or trusting request geometry", async () => {
  const part = globalThis.__lineServer.catalog.parts.find(p => p.kind === "pipe" && p.wallThickness && p.outerDiameter);
  const response = await api.POST(request([part.id]));assert.equal(response.status,200);
  const item = (await response.json()).items[part.id];assert.equal(item.outerDiameter,part.outerDiameter);assert.equal(item.wall,part.wallThickness);
  assert.equal(item.length,null);assert.ok(item.issues.some(i=>/монтажная длина/.test(i)));
});

test("legacy insertion geometry supplies calculator variants with exact end IDs without changing the price row", async () => {
  const response=await api.POST(request(['suction-table:ff-65'])); assert.equal(response.status,200);
  const geometry=(await response.json()).items['suction-table:ff-65'];
  assert.equal(geometry.length,null); assert.equal(geometry.shape,undefined);
  const variant=geometry.insertionBodies.find(b=>b.pn===16&&b.leftPartId==='воротники-002-r0035'&&b.rightPartId==='воротники-002-r0035');
  assert.ok(variant); assert.equal(variant.length,110); assert.equal(variant.outer,76.1); assert.equal(variant.wall,2.5);
  assert.equal(variant.leftAxial,25); assert.equal(variant.rightAxial,25);
});

test("ordinary 3D clients receive the documented KMS dimensions by PN and an exact unscaled mesh", async () => {
  const response=await api.POST(request(["компенсаторы-001-r0119"]));assert.equal(response.status,200);
  const geometry=(await response.json()).items["компенсаторы-001-r0119"];
  assert.equal(geometry.length,null);
  assert.equal(geometry.vibrationModels.find(m=>m.pn===16).length,135);
  assert.equal(geometry.vibrationModels.find(m=>m.pn===16).shape.kind,"mesh");
  assert.equal(geometry.vibrationModels.find(m=>m.pn===25).length,null);
  assert.equal(geometry.vibrationModels.find(m=>m.pn===25).shape,undefined);
});

test("threaded branch geometry serves the reviewed nipple meshes and measured mounting ends", async () => {
  const nipples = [
    [15, 216, "Ниппель Ду 15_1_2.SLDPRT", "G1/2", 25, 10],
    [20, 217, "LD.65.501.20.step", "G3/4", 29, 12],
    [25, 218, "Ниппель Ду 25_1.SLDPRT", "G1", 35, 14],
    [32, 219, "Ниппель Ду32 1 1_4 латунь.SLDPRT", "G1 1/4", 39, 15.5],
    [40, 220, "Ниппель Ду40 1 1_2 латунь.SLDPRT", "G1 1/2", 38, 15],
    [50, 221, "Ниппель Ду50 2 латунь.SLDPRT", "G2", 63, 26.5],
  ];
  const ids = nipples.map(([, position]) => `резьбовые-фитинги-001-r0${position}`);
  const checkId = "suction-table:check-valtec-25";
  const response = await api.POST(request([...ids, checkId]));
  assert.equal(response.status, 200);
  const { items, issues } = await response.json();
  assert.deepEqual(issues, []);
  const mounts = JSON.parse(await readFile(new URL("../data/threaded-line-mounts.json", import.meta.url), "utf8"));
  for (const [index, [dn, , filename, thread, length, depth]] of nipples.entries()) {
    const item = items[ids[index]];
    assert.equal(item.equipmentId, ids[index]);
    assert.equal(item.dn, dn);
    assert.equal(item.length, length);
    assert.equal(item.fidelity, "cad");
    assert.equal(item.shape.kind, "mesh");
    assert.equal(item.cadSource.path.split("/").at(-1), filename);
    assert.equal(item.shape.meshUrl, `/model-assets/model-${item.cadSource.hash}-v1.stl`);
    const mesh = await readFile(new URL(`../public${item.shape.meshUrl}`, import.meta.url));
    assert.equal(mesh.length, 84 + 50 * mesh.readUInt32LE(80));
    assert.equal(createHash("sha256").update(mesh).digest("hex"), mounts.find(row => row.equipmentId === item.equipmentId).stlSha256);
    assert.deepEqual(item.ports.map(port => [port.id, port.point, port.axis]), [["left", [0, 0, 0], [-1, 0, 0]], ["right", [length, 0, 0], [1, 0, 0]]]);
    assert.deepEqual(item.ports.map(port => [port.connection, port.thread, port.gender, port.threadDepthMm, port.provisional]),
      Array.from({ length: 2 }, () => ["threaded", thread, "male", depth, true]));
    if (dn === 32 || dn === 50) assert.ok(item.issues.some(issue => issue.includes("паспортная длина")));
  }
  const check = items[checkId];
  assert.equal(check.length, 61.5);
  assert.equal(check.fidelity, "cad");
  assert.match(check.source, /VT\.151\.N\.06/);
  assert.deepEqual(check.ports.map(port => [port.thread, port.gender, port.threadDepthMm, port.provisional]),
    Array.from({ length: 2 }, () => ["G1", "female", 15.5, true]));
});

test("DN20 membrane-tank nipple gets its reviewed wall through the real geometry endpoint", async () => {
  const id="сгоны-резьба-002-r0018",original=globalThis.__lineServer.source.items.find(p=>p.id===id),before=JSON.stringify(original);
  const response=await api.POST(request([id]));assert.equal(response.status,200);
  const geometry=(await response.json()).items[id];
  assert.equal(geometry.outerDiameter,26.9);assert.equal(geometry.wall,2.6);assert.equal(geometry.length,null);
  assert.match(geometry.source,/Ц0000003619/);assert.equal(JSON.stringify(original),before);
  assert.equal(globalThis.__lineServer.catalog.parts.find(p=>p.id===id).pn,null,"wall data must not confer a pressure rating");
});

test("the API serves distinct pressure-rated SolidWorks checks and keeps the correct 010C DN50 source", async () => {
  const cases = [[25, 16, 58, 12, "G1"], [25, 25, 66, 12, "G1"], [32, 16, 66, 12, "G1 1/4"],
    [40, 16, 71, 16, "G1 1/2"], [65, 16, 122, 16.5, "G2 1/2"]];
  const ids = cases.map(([dn, pn]) => `suction-table:check-library-${dn}-pn${pn}`);
  const wafer40 = "suction-table:check-010c-40", wafer50 = "обратные-клапаны-001-r0066";
  const response=await api.POST(request([...ids, wafer40, wafer50]));
  assert.equal(response.status,200);
  const { items, issues }=await response.json();
  assert.deepEqual(issues,[]);
  for (const [i,[dn,pn,length,depth,thread]] of cases.entries()) {
    const item=items[ids[i]];
    assert.equal(item.dn,dn);
    assert.equal(item.length,length);
    assert.equal(item.fidelity,"cad");
    assert.ok(item.cadSource.path.endsWith(`PN${pn}.SLDPRT`));
    assert.deepEqual(item.shape.modelRotation,[0,0,180]);
    assert.deepEqual(item.shape.modelPosition,[length/2,0,0]);
    assert.deepEqual(item.ports.map(port=>[port.pn,port.thread,port.gender,port.threadDepthMm]),
      Array.from({length:2},()=>[pn,thread,"female",depth]));
  }
  assert.notEqual(items[ids[0]].cadSource.hash,items[ids[1]].cadSource.hash);
  assert.ok(items[wafer40].valveModels[0].cadSource.path.endsWith("010С DN40.SLDPRT"));
  const dn50=items[wafer50].valveModels[0];
  assert.ok(dn50.cadSource.path.endsWith("010С DN50.stp"));
  assert.ok(Math.abs(dn50.shape.meshBounds[3]-dn50.shape.meshBounds[0]-107)<.01);
});

test("the API returns the LD Pride 47 lever models and measured end datums for all sizes", async () => {
  const cases = [
    [15,49,"G1/2","LD Pride 47.301.15.0.step",[12,11.809],[0,0,-90],[38.02904,0,0]],
    [20,55,"G3/4","Ld_pride_47_20_40Pn Р.SLDPRT",[12,14],[90,0,0],[26.5,0,0]],
    [25,64,"G1","Ld_pride_47_25_40Pn Кран шаровой DN25х1.SLDPRT",[14,14],[90,0,0],[32,0,0]],
    [32,75.65,"G1 1/4","Кран шаровый Ld_pride_47_32_40Pn Р.SLDPRT",[15,15],[90,0,0],[38,0,0]],
    [40,86,"G1 1/2","Кран шаровой Ld_pride_47_40_40Pn Р.SLDPRT",[16,17],[180,0,0],[66.5,0,0]],
    [50,95,"G2","LD Pride 47.301.50.0.step",[17.5,19],[0,0,-90],[57,0,0]],
  ];
  const ids=cases.map((_,i)=>`шаровые-краны-001-r0${193+i}`);
  const response=await api.POST(request(ids));
  assert.equal(response.status,200);
  const {items,issues}=await response.json();
  assert.deepEqual(issues,[]);
  const mounts=JSON.parse(await readFile(new URL("../data/threaded-line-mounts.json",import.meta.url),"utf8"));
  for(const [index,[dn,length,thread,filename,depths,rotation,position]] of cases.entries()){
    const item=items[ids[index]], mount=mounts.find(row=>row.equipmentId===item.equipmentId);
    assert.equal(item.dn,dn);
    assert.equal(item.length,length);
    assert.equal(item.fidelity,"cad");
    assert.equal(item.cadSource.path.split("/").pop(),filename);
    assert.deepEqual(item.shape.modelRotation,rotation);
    assert.deepEqual(item.shape.modelPosition,position);
    assert.deepEqual(item.ports.map(port=>[port.point,port.thread,port.gender,port.threadDepthMm]),
      depths.map((depth,i)=>[[i?length:0,0,0],thread,"female",depth]));
    const mesh=await readFile(new URL(`../public${item.shape.meshUrl}`,import.meta.url));
    assert.equal(createHash("sha256").update(mesh).digest("hex"),mount.stlSha256);
  }
});
