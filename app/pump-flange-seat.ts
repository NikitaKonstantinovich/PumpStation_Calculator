import manifest from "../public/model-assets/manifest.json";
import type { Pump } from "./pump-catalog";
import { measuredFlangeSeat, narrowSeatWasher } from "./model-editor/cad-flange-mount";
import { cdmDrawingPort, cdmReferenceMount } from "./model-editor/cdm-drawing-mount";
import { pumpVibrationDrilling } from "./pump-vibration-drilling";
import type { PumpProfile } from "./model-editor/model";
import { pumpCadProfile } from "./model-editor/pump-cad-profile";
import { resolveStationPumpLayout } from "./model-editor/pump-spatial";

const profiles = manifest.profiles as unknown as Record<string, PumpProfile | undefined>;

export function pumpJointDrilling(pump: Pump | undefined, side: "inlet" | "outlet", seat?: { circle?: number; holes: number }) {
  if (!pump) return;
  if (pump.manufacturer !== "CNP" || pump.series !== "CDM") {
    const drilling = pump[side]?.flange_drilling;
    if (!seat?.circle || !drilling || typeof drilling !== "object" || Array.isArray(drilling)) return;
    const measured = pumpVibrationDrilling(pump.id, side);
    if (!measured || measured.diameter !== drilling.boltHoleMm || seat.holes !== drilling.boltHoles ||
        measured.holes !== seat.holes || typeof drilling.boltCircleMm !== "number" ||
        Math.abs(drilling.boltCircleMm - seat.circle) > .1 || Math.abs(measured.circle - seat.circle) > .1) return;
    return { circle: seat.circle, holes: seat.holes, holeDiameterMm: measured.diameter, pn: Number(pump[side]?.pn_nominal_bar) || undefined };
  }
  const port = cdmDrawingPort(pump, {id:side,point:[0,0,0]});
  const native = seat?.circle ? seat : pumpVibrationDrilling(pump.id,side);
  const circle = port.boltCircleMm ?? native?.circle, holes = port.boltHoles ?? native?.holes;
  if (circle && holes) return { circle: Number(circle.toFixed(2)), holes, pn: Number(pump[side]?.pn_nominal_bar) || undefined };
}

export function pumpFlangeSeat(pump: Pump | undefined, side: "inlet" | "outlet") {
  if (!pump) return;
  const frame = pump.mounting?.frameV1 as { cad?: { sourceHash?: string } } | undefined;
  const { profile, scope } = pumpCadProfile(pump, profiles[pump.id], frame?.cad?.sourceHash);
  if (!profile) return;
  const layout = resolveStationPumpLayout(pump, profile);
  const port = layout.ports.find(p => p.id === side);
  if (layout.info.envelope !== "cad" && (!port || !cdmReferenceMount(pump.id, layout.ports, port))) return;
  let seat = port && measuredFlangeSeat(profile.sourceHash, port);
  if (!port) {
    // Until the flow is confirmed, either physical flange can be the inlet.
    const [a, b] = ["port-a", "port-b"].map(id => {
      const p = layout.ports.find(candidate => candidate.id === id);
      return p && measuredFlangeSeat(profile.sourceHash, p);
    });
    if (a && b && a.thickness === b.thickness) seat = a;
  }
  if (seat) return { thickness: seat.thickness, holes: seat.holes, circle: seat.circle, pumpSeat: seat.seat && {
    diameter: seat.seat.bolt, washerId: narrowSeatWasher(seat.seat)?.id,
    maxProjection: seat.seat.blockedProjection !== undefined ? seat.seat.projection : undefined,
  }, source: `По STEP от привалочной плоскости ${side === "inlet" ? "всасывающего" : "напорного"} патрубка насоса до опоры крепежа ${seat.thickness} мм. ${scope === "model_reference" ? "Обмер относится к компоновочной модели. " : ""}${seat.source}` };
}
