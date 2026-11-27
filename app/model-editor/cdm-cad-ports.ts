import evidence from "../../data/cdm-reviewed-cad-ports.json";
import manifest from "../../public/model-assets/manifest.json";
import type { Port, PumpProfile } from "./model";
import type { Pump } from "../pump-catalog";
import { cadFlangeMount } from "./cad-flange-mount";
import { cdm15_6CadSource } from "./cdm15-6-cad";

const reviewed = evidence as Readonly<Record<string, {
  source: string;
  bounds: number[];
  points: number[][];
  markerFaces: number[];
}>>;
const same = (a: readonly number[] | undefined, b: readonly number[]) =>
  a?.length === b.length && a.every((value, i) => Math.abs(value - b[i]) < .01);
const legacyModels = manifest.profiles as Readonly<Record<string, { sourceHash: string } | undefined>>;

export function confirmedCdmFlangePort(pump: Pump, profile: PumpProfile | undefined, scope: string | undefined, port: Port, pn?: number | null): boolean {
  if (!profile || pump.manufacturer !== "CNP" || pump.series !== "CDM" || (port.id !== "inlet" && port.id !== "outlet")) return false;
  if (profile.pumpId !== pump.id) return false;
  const review = reviewed[profile.sourceHash], inlet = port.id === "inlet";
  const seat = cadFlangeMount(profile.sourceHash, port)?.seat;
  const original = pump[port.id];
  const reference = scope === "model_reference" || cdm15_6CadSource(pump.id,profile.sourceHash);
  const exact = scope === "variant_step" || scope === undefined && /^\d+$/.test(pump.id) && profile.mapping === "catalog_execution_match";
  const legacyReference = scope === undefined && /^\d+$/.test(pump.id) && profile.mapping === "execution_review" &&
    legacyModels[pump.id]?.sourceHash === profile.sourceHash;
  if (!seat || !(reference || exact || legacyReference) || !same(port.point, seat.point) || !same(port.axis, [inlet ? -1 : 1,0,0])) return false;
  if (reference) {
    if (typeof original?.installation_source !== "string" || !original.installation_source.includes("CDM_CDMF_220626.pdf") ||
        typeof original.axis_height_mm !== "number" || typeof original.face_to_face_mm !== "number" || original.layout !== "inline_opposed" ||
        Math.abs(seat.point[2]-profile.bounds[2]-original.axis_height_mm) > .1 ||
        !same(seat.point, [inlet ? 0 : original.face_to_face_mm,0,0])) return false;
  } else if (!review || review.source !== profile.source || !same(profile.bounds, review.bounds) ||
      !same(port.point, review.points[inlet ? 0 : 1])) return false;
  if (legacyReference) {
    const span = pump.dimensions?.flange_face_to_face, height = pump.dimensions?.flange_center_height;
    if (typeof span !== "number" || typeof height !== "number" || Math.abs(seat.point[2]-profile.bounds[2]-height) > .1 ||
        !same(seat.point, [inlet ? 0 : span,0,0])) return false;
  }
  const rawType = String(original?.type ?? original?.connection_type ?? original?.connection ?? "").toLowerCase();
  const pressureClasses = String(original?.pressure_class ?? "").match(/\d+(?:[.,]\d+)?/g) ?? [];
  const rated = [original?.maxPressure, original?.max_working_pressure_bar, original?.pn_nominal_bar,
    Math.max(...pressureClasses.map(value => Number(value.replace(",", "."))))].filter((n): n is number => typeof n === "number" && n > 0);
  return port.connection === "flanged" && ["flange", "flanged", "round_flange"].includes(rawType) &&
    !!port.dn && port.dn === (original?.dn ?? (inlet ? pump.inletDn : pump.outletDn)) &&
    (!pn || !rated.length || pn <= Math.min(...rated));
}

/** Flow belongs to the measured STEP and its coordinates, independently of
 * whether its motor execution qualifies as an exact catalogue match. */
export function applyCdmCadPorts(profile: PumpProfile): PumpProfile {
  const review = reviewed[profile.sourceHash];
  if (!review || review.source !== profile.source || !same(profile.bounds, review.bounds) ||
      profile.ports.length !== 2) return profile;
  const inlet = profile.ports.find(p => p.id === "port-a");
  const outlet = profile.ports.find(p => p.id === "port-b");
  if (!inlet || !outlet || !same(inlet.point, review.points[0]) || !same(outlet.point, review.points[1]) ||
      !same(inlet.axis, [-1, 0, 0]) || !same(outlet.axis, [1, 0, 0])) return profile;
  const source = "Присоединительные плоскости измерены по STEP. Направление подтверждено стрелками на корпусе CDM.";
  return {
    ...profile,
    ports: [{ ...inlet, id: "inlet", source }, { ...outlet, id: "outlet", source }],
    warnings: profile.warnings.filter(w => w !== "Назначение патрубков для автоматической обвязки требует проверки."),
  };
}
