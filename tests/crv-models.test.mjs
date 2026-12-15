import assert from "node:assert/strict";
import test from "node:test";
import {loadRuntimeModelAssets} from "../scripts/local-runtime-models.mjs";
import {load, json, resources} from "./fixtures/station-specification.mjs";

const {catalogPumpPort, pumpPortChoices, resolvePumpPort} = await load("pump-ports");
const {dnSourcePort} = await load("node-tools/dn-runtime");
const {pumpCadProfile} = await load("model-editor/pump-cad-profile");
const {resolvePumpSpatial, resolveStationPumpLayout} = await load("model-editor/pump-spatial");
const pumps = resources.pumps.filter(p => p.manufacturer === "VANDJORD" && p.series === "CRV");
const canonical = p => ({...p, id:"VANDJORD:CRV:" + p.article, execution:p.model, catalogSource:"pump_catalog_v2"});
const register = await json("data/crv-connections.json");

test("each CRV article resolves by both project IDs to its own published CAD and two rated flange faces", async () => {
  const assets = new Map((await loadRuntimeModelAssets()).map(a => [a.name, a.meshHash]));
  const factory = new Map(Object.values((await json("data/crv-mounting.json")).models).filter(p => p.pumpId).map(p => [p.article,p]));
  const drawn = (await json("data/crv-drawing-models.json")).models;
  assert.equal(pumps.length, 678);
  assert.equal(factory.size, 392);
  assert.equal(Object.keys(drawn).length, 286);
  for (const old of pumps) {
    const current = canonical(old), native = factory.get(old.article);
    const expected = native ?? drawn[current.id].profile, connection = register[old.article];
    assert.equal(connection.name,old.model);
    if (!native) assert.equal(drawn[current.id].execution,old.model);
    for (const pump of [old,current]) {
      const {profile} = pumpCadProfile(pump);
      assert.equal(profile.sourceHash, expected.sourceHash, pump.id);
      assert.equal(profile.source, expected.source);
      assert.equal(assets.get(profile.meshUrl.split("/").pop()), expected.meshHash);
      const layout = resolveStationPumpLayout(pump, profile);
      assert.equal(layout.info.envelope, "cad");
      assert.deepEqual(layout.ports.map(p => p.id), ["inlet","outlet"]);
      const [a,b] = layout.ports;
      assert.ok(a.point[0] < b.point[0] && a.point[2] === b.point[2]);
      assert.deepEqual(a.axis, [-1,0,0]);
      assert.deepEqual(b.axis, [1,0,0]);
      for (const side of ["inlet","outlet"]) {
        const port = catalogPumpPort(pump.id,side,pump);
        assert.deepEqual([port.dn,port.connection,port.maxPressure], [connection.dn,"flanged",connection.pn]);
        assert.deepEqual(dnSourcePort(pump,side),port);
      }
      if (native) assert.deepEqual(resolvePumpSpatial(pump,profile).ports.map(p => p.id), ["port-a","port-b"]);
      else assert.equal(profile.mapping,"crv_drawing_reference");
    }
  }
});

test("a CRV multiflange keeps the selected DN and the separate pressure limit at the inlet", () => {
  const pump = canonical(pumps.find(p => register[p.article].options?.includes(25)));
  assert.deepEqual(pumpPortChoices(pump.id,"inlet").map(p => p.dn),[25,32]);
  assert.equal(dnSourcePort(pump,"inlet").dn,32);
  const inlet = {...pump.inlet,dn:25,max_inlet_pressure_bar:6,pn_nominal_bar:16};
  const port = dnSourcePort({...pump,inlet},"inlet");
  assert.deepEqual([port.dn,port.maxPressure,port.maxInletPressure],[25,16,6]);
  const override = {pumpId:pump.id, dn:25, connection:"flanged", source:"Проект"};
  assert.equal(resolvePumpPort({pumpSuctionPort:override},{selectedPumpId:pump.id},false,"inlet",pump).dn,25);
  assert.equal(pumpCadProfile({...pump,article:"other"}).profile,undefined);
  assert.equal(catalogPumpPort(pump.id,"inlet",{...pump,article:"other"}),null);
});
