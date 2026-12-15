import catalog from "../../data/flange-cad-mounts.json";
import horizontal from "../../data/end-suction-flange-mounts.json";
import { reonVibrationFlangeMounts } from "../reon-vibration";
import { crvFlangeMount } from "./crv-mounting";
import type { FlangeMount } from "./fastener-types";
import type { Port } from "./model";
import { reviewedMvMounts } from "./onis-flow";
import { mblFlangeMount } from "./onis-mbl-flanges";
import washerStock from "../../data/flange-hardware-supplement.json";

type Mounts = Record<string, Record<string, FlangeMount> | undefined>;

export function cadFlangeMount(hash: string, port: Port): FlangeMount | undefined {
  const model = (catalog.models as unknown as Mounts)[hash];
  // Unassigned flow roles still identify physical faces by their measured coordinates.
  const physical = /^port-[ab]$/.test(port.id) && port.axis ? Object.values(model ?? {}).filter(m =>
    m.seat && m.seat.point.every((v,i) => Math.abs(v-port.point[i]) < .01) &&
    m.axis.every((v,i) => Math.abs(v-port.axis![i]) < .001)) : [];
  return crvFlangeMount(hash, port) ?? model?.[port.id] ?? (physical.length === 1 ? physical[0] : undefined)
    ?? (reonVibrationFlangeMounts as unknown as Mounts)[hash]?.[port.id]
    ?? (horizontal as unknown as Mounts)[hash]?.[port.id] ?? reviewedMvMounts(hash)?.[port.id] ?? mblFlangeMount(hash,port);
}

export function narrowSeatWasher(seat?: FlangeMount["seat"]) {
  if (!seat || seat.landRadius >= seat.washerOD/2 || !seat.hexClear || !seat.boreClear) return;
  // The M16 annulus is probed directly. The M24 annulus is fully contained
  // in the unobstructed DIN 125 gauge with the same bore and thickness.
  if (seat.bolt === 16 && seat.din433Clear !== true || seat.bolt === 24 && !seat.washerClear) return;
  const stock = washerStock.find(item => item.family.includes("DIN433") &&
    item.fields.some(f => f.column === "DIAMETER" && f.value === seat.bolt));
  if (!stock) return;
  const size = (column: string) => Number(stock.fields.find(f => f.column === column)?.value);
  const inner = size("ID"), outer = size("OD"), width = size("WIDTH");
  if (width <= seat.washer && inner > seat.bolt && outer/2 <= seat.landRadius + .001 && outer/2 > seat.exitRadius &&
      (seat.bolt === 16 || seat.bolt === 24 && inner >= 25)) return { id: stock.id, inner, outer, width, diameter: seat.bolt };
}

/** Distance from the sealing face to the back bearing land. A raised face
 * can sit ahead of the plane where the cylindrical bolt holes begin. */
export function measuredFlangeSeat(hash: string, port: Port) {
  const mount = cadFlangeMount(hash, port);
  if (!mount || mount.holeKind !== "through" || !mount.holes.length || !(mount.thickness > 0)
    || !port.axis || (port.connection && port.connection !== "flanged")
    || Math.hypot(...port.axis.map((v, i) => v - mount.axis[i])) > .001) return;
  const offset = port.point.map((v, i) => v - mount.face[i]);
  const setback = offset.reduce((sum, v, i) => sum + v * mount.axis[i], 0);
  if (Math.hypot(...offset.map((v, i) => v - setback * mount.axis[i])) > .2) return;
  const thickness = Number((mount.thickness + setback).toFixed(3));
  if (!(Number.isFinite(thickness) && thickness > 0)) return;
  const circles = mount.holes.map(point => {
    const delta = point.map((v,i) => v - mount.face[i]);
    const axial = delta.reduce((sum,v,i) => sum + v*mount.axis[i], 0);
    return 2*Math.hypot(...delta.map((v,i) => v-axial*mount.axis[i]));
  });
  const circle = circles.every(d => Math.abs(d-circles[0]) < .2) ? Number(circles[0].toFixed(2)) : undefined;
  return { thickness, source: mount.source, seat: mount.seat, holes: mount.holes.length, circle };
}
