import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildChlftPump } from "../app/chlft-catalog.mjs";
import { loadTs } from "./load-ts.mjs";

const read = async path => JSON.parse(await readFile(new URL("../" + path, import.meta.url), "utf8"));
const { models, source } = await read("data/pump-catalog/chlft.json");
const { pumpMountingSection } = await loadTs(new URL("../app/node-tools/pump-mounting-card.ts", import.meta.url));
const { pumpConnectionRow } = await loadTs(new URL("../app/node-tools/pump-connection-card.ts", import.meta.url));

test("all 102 order codes use the factory hole and port datums for their own size and motor phase", () => {
  // CNP CHL_27082025, printed pp. 27–29: L2 for the 28 pump sizes in table order.
  const firstRows = [87,105,123,141,159, 105,132,162,188,213, 128,128,158,188,218,
    125,125,155,185,215, 150,150,195,336, 150,150,291,336];
  const wideBase = new Set(["CHLF(T)15-40", "CHLF(T)20-30", "CHLF(T)20-40"]);
  const articles = new Set();
  assert.equal(models.length, firstRows.length);
  for (const [i, model] of models.entries()) {
    const d = model.dimensions;
    const [axial, transverse, bore, bolt, clamp] = wideBase.has(model.model) ? [140,190,12,10,11] : [138,108,9,8,6.5];
    for (const offer of model.offers) {
      assert.ok(!articles.has(offer.article));
      articles.add(offer.article);
      const pump = buildChlftPump(model, offer, source);
      const mounting = pump.mounting.frameV1, datum = firstRows[i] + axial / 2;
      assert.equal(mounting.datumFromInletMm, datum);
      assert.deepEqual(mounting.holes.map(h => [h.x,h.y+datum,h.diameterMm]), [
        [-transverse/2,firstRows[i],bore], [-transverse/2,firstRows[i]+axial,bore],
        [transverse/2,firstRows[i],bore], [transverse/2,firstRows[i]+axial,bore],
      ]);
      assert.equal(mounting.clampHeightMm, clamp);
      assert.equal(mounting.boltDiameterMm, bolt);
      assert.ok(mounting.fastenerSource.includes(model.referenceStepHash));
      assert.equal(pump.mounting.frameChannelV1.flowOffsetMm, datum);
      assert.deepEqual(pump.mounting.frameChannelV1.bodyBounds, mounting.bounds);
      const ports = pump.spatialData.ports;
      assert.deepEqual(ports.map(p => p.axis), [[-1,0,0],[0,0,1]]);
      assert.deepEqual(ports.map(p => p.point), [[0,0,0],[d.inletToOutletAxisMm,0,d.outletFaceHeightMm-d.inletAxisHeightMm]]);
      assert.ok(ports.every(p => p.source.includes("стр. " + model.page) && !p.provisional));
      assert.equal(pump.spatialData.coordinateSystem, "inlet");
      const motor = offer.phase === 3 ? d.threePhase : d.singlePhase;
      const [xmin,ymin,zmin,xmax,ymax,zmax] = pump.spatialData.boundsMm;
      assert.deepEqual([xmin,xmax,zmin,zmax-zmin], [0,motor.lengthMm,-d.inletAxisHeightMm,motor.heightMm]);
      assert.ok(ymin <= -motor.motorDiameterMm/2 && ymax >= motor.motorDiameterMm/2);
      assert.deepEqual([pump.inlet.thread_designation,pump.outlet.thread_designation], [model.inletConnection,model.outletConnection]);
      for (const side of ["inlet","outlet"]) {
        assert.ok(pump[side].source.includes(model.model));
        assert.equal(pump[side].threadGender,"female");
        assert.match(pump[side].threadGenderSource,/стр\. 7/);
        assert.ok(pumpConnectionRow(pump,side)[1].endsWith(pump[side].thread_designation+" ВР"));
      }
    }
  }
  assert.equal(articles.size,102);
});

test("CHLF(T)20-20 shows the four Ø9 holes, mounting rows and both G2 nozzles in the legacy and order-code catalogues", async () => {
  const model = models.find(m => m.model === "CHLF(T)20-20"), legacy = await read("public/pumps.json");
  const serialized = legacy.find(p => p.id === model.id);
  const standard = model.offers.find(o => o.article === "CHLFT20-20LSWPC");
  const pump = buildChlftPump(model, standard, source);
  assert.deepEqual(serialized.mounting, pump.mounting);
  assert.deepEqual(serialized.spatialData, pump.spatialData);
  for(const side of ["inlet","outlet"]) assert.deepEqual(serialized[side],pump[side]);
  assert.equal(pump.spatialData.boundsMm[3], 440);
  assert.equal(pump.spatialData.boundsMm[5], 122);
  assert.deepEqual(pump.spatialData.ports[1].point,[126,0,110]);
  assert.deepEqual([pump.inlet.dn,pump.outlet.dn], [50,50]);
  const section = pumpMountingSection(pump);
  const values = Object.fromEntries(section.rows.map(row => [row.key,row.value]));
  assert.equal(values.mountingFirstRow,"150 мм");
  assert.equal(values.mountingBore,"9 мм");
  assert.equal(values.mountingCount,"4");
  const single = buildChlftPump(model,model.offers.find(o => o.article === "CHLFT20-20LDWPC"),source);
  assert.equal(single.dimensions.overall_length,451);
  assert.equal(single.dimensions.overall_height,270);
  assert.equal(single.mounting.frameV1.datumFromInletMm,pump.mounting.frameV1.datumFromInletMm);
});
