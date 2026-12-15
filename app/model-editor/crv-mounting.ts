import data from "../../data/crv-mounting.json";
import type { Pump } from "../pump-catalog";
import type { FlangeMount } from "./fastener-types";
import type { Bounds, Port, PumpProfile, Vec3 } from "./model";
import type { Mounting } from "../frame-calculation/types";
import { crvConnection } from "../crv-connections";
export { isCrv } from "../crv-connections";

export type CrvInlet = "port-a" | "port-b";
export type CrvFlowConfirmations = Record<string, { sourceHash: string; inlet: CrvInlet }>;

type Flange = {
  point: number[];
  boreMm: number;
  outerMm: number;
  gripMm: number;
  openings: { diameter: number; ends: number[][] }[];
};
type Pattern = { pitch: number[]; holeMm: number; footMm: number; flanges: Flange[]; dn?: number; catalogueSpanMm?: number };
const patterns: Pattern[] = data.patterns;
const models: Partial<Record<string, { pattern: number; pumpId: string | null; article: string | null; source: string; name: string; bounds: number[] }>> = data.models;
const byPump = new Map(Object.entries(models).flatMap(([hash, row]) => row?.pumpId ? [[row.pumpId, hash] as const] : []));

export const isCrvInlet = (id: unknown): id is CrvInlet => id === "port-a" || id === "port-b";

export function crvMounting(hash: string | undefined) {
  const model = hash ? models[hash] : undefined;
  if (model && hash) return { ...patterns[model.pattern], ...model, hash, bounds: model.bounds as Bounds };
}

export function crvPumpMounting(pump: Pump) {
  const match=crvConnection(pump.id,pump);
  const row=match && crvMounting(byPump.get(match.id));
  if (row && row.article===match.article && row.name==="VANDJORD "+match.name) return row;
}

export function crvPreparedProfile(pump: Pump): PumpProfile | undefined {
  const row = crvPumpMounting(pump);
  if (row) return { pumpId: pump.id, source: row.source, sourceHash: row.hash, bounds: row.bounds,
    meshUrl: `/model-assets/model-${row.hash}-v1.stl`, mapping: "manufacturer_dwg_exact_article",
    ports: crvPorts(row), warnings: crvMountingNotes(row) };
}

export const crvLibraryMountings = () => Object.keys(models).flatMap(hash => {
  const row = crvMounting(hash);
  return row ? [row] : [];
});

export function crvPumpFrameMounting(pump: Pump | undefined): Mounting | null {
  const row = pump && crvPumpMounting(pump);
  if (!row) return null;
  const y = row.flanges[0].point[1];
  const radius = Math.max(Math.abs(row.bounds[1] - y), Math.abs(row.bounds[4] - y));
  const flowRadius = Math.max(-row.bounds[0], row.bounds[3]);
  const points = crvBaseHoles(row);
  return { verified: true, source: data.source, footThicknessMm: row.footMm,
    boltDiameterMm: [22, 20, 18, 16, 14, 12, 10, 8].find(size => size + 1 <= row.holeMm) ?? null,
    flangeFaceToFaceMm: row.flanges[1].point[0] - row.flanges[0].point[0],
    bounds: { minX: -radius, maxX: radius, minY: -flowRadius, maxY: flowRadius },
    holes: points.map(([flow, transverse], i) => ({ id: `foot-${i}`, owner: pump!.id, x: transverse - y, y: flow, diameterMm: row.holeMm })),
    cad: { sourceHash: row.hash, anchorMm: [0, y, 0], boundsMm: row.bounds, pointsMm: points },
  };
}

export function crvBaseHoles(mounting: Pattern): Vec3[] {
  const [x, y] = mounting.pitch.map(p => p / 2);
  const centreY = mounting.flanges[0].point[1];
  return [-x, x].flatMap(a => [-y, y].map((b): Vec3 => [a, centreY + b, 0]));
}

export function crvMountingNotes(mounting: Pattern, inlet?: CrvInlet) {
  const span = mounting.flanges[1].point[0] - mounting.flanges[0].point[0];
  const notes = [inlet ? `Вход ${inlet === "port-a" ? "A (−X)" : "B (+X)"} подтверждён по стрелке на насосе.` : "Подтвердите вход A или B по стрелке на корпусе насоса.",
    `Монтажная сетка ${mounting.pitch.join(" × ")} мм, 4 отверстия Ø${mounting.holeMm} мм. Между плоскостями фланцев ${span} мм по STEP.`];
  if (mounting.catalogueSpanMm !== undefined) notes.push(`В заводской таблице BIM a3 = ${mounting.catalogueSpanMm} мм. Перед изготовлением обвязки проверьте расстояние на насосе.`);
  if (mounting.dn === undefined) notes.push("Номинальный DN требует сверки с паспортом насоса.");
  return notes;
}

export function crvPorts(mounting: Pattern, inlet?: CrvInlet): Port[] {
  return mounting.flanges.map((flange, i) => {
    const side = i === 0 ? "port-a" : "port-b";
    return {
      id: inlet ? (inlet === side ? "inlet" : "outlet") : side,
      point: [...flange.point] as Vec3, axis: [i === 0 ? -1 : 1, 0, 0], up: [0, 0, 1],
      dn: mounting.dn, boreMm: flange.boreMm, purpose: "connection", connection: "flanged",
      plane: "mating-face", source: data.source,
      provisional: !inlet || mounting.catalogueSpanMm !== undefined || mounting.dn === undefined,
    };
  });
}

export function crvFlangeMount(hash: string, port: Port): FlangeMount | undefined {
  const mounting = crvMounting(hash);
  const i = port.axis?.[0] === -1 ? 0 : port.axis?.[0] === 1 ? 1 : -1;
  const flange = mounting?.flanges[i];
  if (!flange || !port.point.every((v, j) => Math.abs(v - flange.point[j]) < .01)) return;
  const openings = flange.openings.map(({ diameter, ends: [[y1, z1], [y2, z2] = [y1, z1]] }) => ({
    start: [flange.point[0], y1, z1] as Vec3, end: [flange.point[0], y2, z2] as Vec3, diameter,
  }));
  return {
    source: data.source, face: [...flange.point] as Vec3, axis: [i === 0 ? -1 : 1, 0, 0],
    thickness: flange.gripMm, holeKind: "through", bearingOuter: flange.outerMm,
    holes: openings.map(o => o.start.map((v, j) => (v + o.end[j]) / 2) as Vec3),
    holeDiameter: Math.min(...openings.map(o => o.diameter)), openings,
  };
}
