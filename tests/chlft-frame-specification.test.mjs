import assert from "node:assert/strict";
import test from "node:test";
import { buildChlftPump } from "../app/chlft-catalog.mjs";
import { fixture, json, load } from "./fixtures/station-specification.mjs";
import { inputs, pump as heavyPump } from "./fixtures/channel-frame.mjs";

const catalogue = await json("data/pump-catalog/chlft.json");
const frames = await json("data/frame-catalog-import.json");
const fasteners = await json("data/frame-fasteners-import.json");
const components = { items: [...frames.items, ...fasteners.items] };
const calculation = await load("frame-calculation/project");
const { calculateChannelFrame } = await load("frame-calculation/channel");

test("each CHLF(T) execution produces eight drilled frame holes and eight sets of catalogue hardware for two pumps", () => {
  for (const model of catalogue.models) {
    for (const offer of model.offers) {
      const pump = buildChlftPump(model, offer, catalogue.source);
      const project = fixture();
      Object.assign(project.entities["system-input"], { selectedPumpId: pump.id, workingPumpCount: 1, reservePumpCount: 1 });
      Object.assign(project.entities["station-settings"], { stationType: "smart", cabinetSeparate: true, membraneTank: false });
      for (const side of ["suction", "discharge"]) {
        project.entities["station-collectors"][side].configuration = { primary: { spacing: 350 } };
      }
      const work = { original: project, next: project, resources: { pumps: [pump], components }, reasons: [] };
      const state = calculation.beginFrame(work);
      calculation.selectFrameConstruction(state);
      calculation.placeFrame(state);
      calculation.selectFrameVariant(state);
      calculation.frameParts(state);
      const spec = calculation.finishFrame(state).next.entities["station-spec"];
      assert.equal(state.result.estimate, undefined, offer.article);
      assert.ok(!state.result.issues.some(issue => issue.blocking), JSON.stringify([offer.article, state.result.issues]));
      const bolts = state.result.parts.find(part => part.role === "pump-bolts");
      for (const part of [bolts, state.result.parts.find(part => part.role === "pump-rivets")]) {
        const row = spec.items.find(item => item.assemblyRole === part.id);
        assert.equal(row.quantity, 8, offer.article);
        assert.equal(row.equipmentId, part.componentId, offer.article);
        assert.ok(row.equipmentId && part.unitMassKg > 0, offer.article);
        assert.equal(row.price, part.unitPriceRub, offer.article);
        if (part.role === "pump-rivets" || bolts.fastening.diameter === 8) assert.ok(row.price > 0, offer.article);
      }
      assert.equal(state.result.layout.pumps.length, 2);
      for (const seat of state.result.layout.pumps) {
        const holes = state.result.layout.holes.filter(hole => hole.owner === seat.id);
        assert.equal(holes.length, 4, offer.article);
        assert.ok(holes.every(hole => hole.diameterMm === bolts.fastening.hole), offer.article);
        const span = key => Math.max(...holes.map(hole => hole[key])) - Math.min(...holes.map(hole => hole[key]));
        assert.equal(span("x"), model.dimensions.holePitchWidthMm);
        assert.equal(span("y"), model.dimensions.holePitchLengthMm);
        assert.equal(seat.datumFromInletMm, pump.mounting.frameV1.datumFromInletMm);
      }
    }
  }
});

test("a CHLF(T) on a mixed channel frame retains the inlet datum used to place its 3D model", () => {
  const model = catalogue.models.find(row => row.model === "CHLF(T)20-20");
  const offer = model.offers.find(row => row.article === "CHLFT20-20LSWPC");
  const pump = buildChlftPump(model, offer, catalogue.source);
  const result = calculateChannelFrame([{ ...heavyPump, count: 1 }, {
    id: pump.id, name: pump.model, type: pump.type, count: 1, circuit: 2, massKg: pump.weightKg,
    mounting: pump.mounting.frameChannelV1, spacing: heavyPump.spacing,
  }], { ...inputs, cabinetSeparate: true, spacings: [heavyPump.spacing] });
  const seat = result.geometry?.pumps.find(p => p.equipmentId === pump.id);
  assert.ok(seat, JSON.stringify(result.issues));
  assert.equal(seat.datumFromInletMm, 219);
  const holes = result.geometry.holes.filter(hole => hole.owner === seat.id);
  assert.equal(holes.length, 4);
  assert.deepEqual([...new Set(holes.map(hole => hole.y - seat.y + seat.datumFromInletMm))].sort((a,b) => a-b), [150, 288]);
});
