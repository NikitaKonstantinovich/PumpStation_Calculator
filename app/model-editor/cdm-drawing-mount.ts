import type { Pump } from "../pump-catalog";
import type { Port, Vec3 } from "./model";
import type { FlangeMount } from "./fastener-types";
import { flangeHoleCenters } from "./flange-hole-pattern";
import { cadFlangeMount } from "./cad-flange-mount";
import { cdmReferenceProfile } from "./prepared-pump-cad";

// CNP CDM/CDMF 220626. The drilling belongs to the factory nozzle execution.
const drawings = [
  { family: "95", page: 66, dn: 100, height: 140, span: 380 },
  { family: "125", page: 68, dn: 150, height: 180, span: 485 },
  { family: "155", page: 70, dn: 150, height: 180, span: 485 },
  { family: "185", page: 71, dn: 200, height: 200, span: 615 },
  { family: "215", page: 73, dn: 200, height: 200, span: 615 },
];
const grids = [
  { dn: 100, pn: [16], outer: 220, circle: 180, holes: 8, bore: 18 },
  { dn: 100, pn: [25,40], outer: 235, circle: 190, holes: 8, bore: 22 },
  { dn: 150, pn: [16], outer: 285, circle: 240, holes: 8, bore: 22 },
  { dn: 150, pn: [25,40], outer: 300, circle: 250, holes: 8, bore: 28 },
  { dn: 200, pn: [16], outer: 340, circle: 295, holes: 12, bore: 22 },
  { dn: 200, pn: [25], outer: 360, circle: 310, holes: 12, bore: 26 },
  { dn: 200, pn: [40], outer: 375, circle: 320, holes: 12, bore: 30 },
];
const coincident = (a: number[], b: number[], tolerance = .02) => Math.hypot(...a.map((v,i) => v-b[i])) < tolerance;

export function cdmDrawingPort(pump: Pump, port: Port): Port {
  if (pump.manufacturer !== "CNP" || pump.series !== "CDM" || !["inlet","outlet"].includes(port.id)) return port;
  const page = drawings.find(d => pump.model.startsWith("CDM"+d.family+"-"));
  const data = port.id === "inlet" ? pump.inlet : pump.outlet;
  if (!page || data?.dn !== page.dn || data.connection_type !== "flanged" || data.layout !== "inline_opposed" ||
      data.face_to_face_mm !== page.span || data.axis_height_mm !== page.height || typeof data.installation_source !== "string" ||
      !data.installation_source.includes("CDM_CDMF_220626.pdf, стр. "+page.page)) return port;
  const grid = grids.find(g => g.dn === page.dn && g.pn.includes(Number(data.pn_nominal_bar)));
  if (!grid) return port;
  return { ...port, connection: "flanged", dn: grid.dn, boltCircleMm: grid.circle, boltHoles: grid.holes, boltHoleMm: grid.bore,
    source: `${data.installation_source}. Сверловка заводского фланца PN${data.pn_nominal_bar}, ${grid.holes}×Ø${grid.bore} на Ø${grid.circle} мм.` };
}

export function gridForCdmOutline(id: string | undefined, p: Port) {
  if (!id?.startsWith("CNP:CDM:") || !drawings.some(d => d.dn === p.dn && p.source?.includes("CDM_CDMF_220626.pdf, стр. "+d.page))) return;
  return grids.find(g => g.dn === p.dn && g.circle === p.boltCircleMm && g.holes === p.boltHoles && g.bore === p.boltHoleMm);
}

export function cdmDrawingMount(id: string | undefined, p: Port, grip: number): FlangeMount | undefined {
  const grid = gridForCdmOutline(id, p);
  if (!grid || !p.axis || !coincident(p.axis, [p.id === "inlet" ? -1 : 1,0,0]) || !(grip > 0)) return;
  const holes = flangeHoleCenters({kind:"flange", boltCircleMm:grid.circle, boltHoles:grid.holes, boltHoleMm:grid.bore});
  return { source: p.source+" Толщина фланца насоса принята по проектному правилу, "+grip+" мм.",
    holes: holes.map(h => h.map((v,i) => v+p.point[i]) as Vec3), face:p.point, axis:p.axis, holeDiameter:grid.bore,
    bearingOuter:grid.outer, thickness:grip, holeKind:"through" };
}

/** A drawing and an unlabelled STEP may share the same physical nozzle pair.
 * Require both sealing faces, directions and symmetric drilling before reuse. */
export function cdmReferenceMount(id: string | undefined, ports: Port[], port: Port) {
  const profile = cdmReferenceProfile(id);
  if (!profile || !["inlet","outlet"].includes(port.id)) return;
  const pair = ["inlet","outlet"].map(side => {
    const p = ports.find(x => x.id === side);
    const m = p && cadFlangeMount(profile.sourceHash, p);
    return m?.seat && p?.source?.includes("CDM_CDMF_220626.pdf") && p.axis &&
      coincident(p.point, m.seat.point) && coincident(p.axis, m.axis) ? m : undefined;
  });
  const [a,b] = pair;
  if (!a || !b || a.holes.length !== b.holes.length || Math.abs(a.holeDiameter-b.holeDiameter)>.02 ||
      Math.abs(a.thickness-b.thickness)>.02 || !a.holes.every(h=>b.holes.some(k=>Math.hypot(h[1]-k[1],h[2]-k[2])<.02))) return;
  return port.id === "inlet" ? a : b;
}
