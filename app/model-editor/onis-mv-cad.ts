import data from "../../data/onis-mv-cad-models.json";
import type { Bounds, Port, PumpProfile } from "./model";

const models = data.models as unknown as Readonly<Record<string, { profile: PumpProfile }>>;
const legacyIds = new Map(Object.entries(data.legacyIds));

function registeredProfile(pumpId?: string) {
  const id = pumpId && (legacyIds.get(pumpId) ?? pumpId);
  return id && Object.hasOwn(models, id) ? models[id].profile : undefined;
}

export function onisMvCadSource(pumpId?: string, sourceHash?: string): boolean {
  const profile = registeredProfile(pumpId);
  return !!profile && (!sourceHash || profile.sourceHash === sourceHash);
}

/** Keep the station's catalogue inlet and outlet when both drawing faces coincide
 * with the measured pair. The STEP in the parts library retains its neutral A/B ports. */
export function mvStationProfile(pumpId: string, profile: PumpProfile, drawing: {bounds: Bounds; ports: Port[]}): PumpProfile {
  const source = registeredProfile(pumpId);
  if (source?.sourceHash !== profile.sourceHash || source.source !== profile.source ||
      !source.bounds.every((v,i) => Math.abs(v - profile.bounds[i]) < .01) ||
      !source.ports.every(original => profile.ports.some(p => p.id === original.id &&
        p.point.every((v,i) => Math.abs(v - original.point[i]) < .01)))) return profile;
  const a = profile.ports.find(p => p.id === "port-a"), b = profile.ports.find(p => p.id === "port-b");
  const inlet = drawing.ports.find(p => p.id === "inlet"), outlet = drawing.ports.find(p => p.id === "outlet");
  if (!a?.axis || !b?.axis || !inlet?.axis || !outlet?.axis) return profile;
  // The normalized source has its origin at port A. Drawing STEP files use the base centre.
  if (Math.abs(a.point[2] - profile.bounds[2] - (inlet.point[2] - drawing.bounds[2])) > 1 ||
      !b.point.every((v, i) => Math.abs(v - a.point[i] - (outlet.point[i] - inlet.point[i])) < 1) ||
      !a.axis.every((v, i) => Math.abs(v - inlet.axis![i]) < .001) ||
      !b.axis.every((v, i) => Math.abs(v - outlet.axis![i]) < .001)) return profile;
  const note = "Вход и выход для обвязки приняты по монтажной схеме. Обе плоскости совпадают со STEP. Направление потока сверяют по стрелке на насосе.";
  const port = (face: Port, role: Port): Port => ({ ...face, id: role.id, provisional: true, source: [role.source, note].filter(Boolean).join(" ") });
  return { ...profile, ports: [port(a, inlet), port(b, outlet)],
    warnings: [...profile.warnings.filter(w => !w.startsWith("Направление потока MV не подтверждено")), note] };
}
