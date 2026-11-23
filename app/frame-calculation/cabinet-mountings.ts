import type { StationWork } from "../station-specification";
import type { SpecEntity } from "../project-config";
import { componentField, numeric } from "./components";
import { readCabinetDimensions } from "../control-cabinet-dimensions";
import cabinets from "../../data/frame-cabinet-models.json";
import stands from "../../data/frame-stand-models.json";
import squares from "../../data/square-cabinet-models.json";

type CabinetNative = typeof cabinets.assets[600] & { mountingStackMm?: number };

export function cabinetBodyForWidth(widthMm: 600 | 800, heightMm?: number) {
  const reference = cabinets.assets[widthMm];
  const height = heightMm ?? reference.heightMm;
  const native: CabinetNative | undefined = height === widthMm ? squares.cabinets[widthMm]
    : reference.heightMm === height ? reference : undefined;
  const bounds = [...(native ?? reference).bounds] as [number, number, number, number, number, number];
  if (!native) {
    bounds[1] = -height / 2;
    bounds[4] = height / 2;
  }
  return { reference, native, bounds, heightMm: height, depthMm: bounds[5] - bounds[2] };
}

export const CABINET_MOUNT_REVISION = squares.revision;

export function bentCabinetProfileBoltLength(cabinetStackMm: number) {
  // Profile depth ahead of the receiving wall, cabinet stack, washer, head,
  // wall thickness and the installed reach of the rivet nut.
  const minimumMm = 16.5 + cabinetStackMm + 2 + 1.5 + 2 + 11;
  return minimumMm <= 35 ? 35 : 40;
}

export function cabinetStandPair(widthMm: 600 | 800, heightMm: number) {
  if (widthMm === 600) return [stands.assets.left, stands.assets.right] as const;
  if (heightMm === 800) return [squares.stands.left, squares.stands.right] as const;
  return [stands.assets.left1800, stands.assets.right1800] as const;
}

export function cabinetStandByHash(hash: string) {
  return [...Object.values(stands.assets), ...Object.values(squares.stands)].find(stand => stand.sourceHash === hash);
}

/** Use the selected cabinet's width. The owner approved 600 mm for missing or
 * unsupported sizes (including 400 mm Smart cabinets) on 2026-11-11. */
export function cabinetFrameWidth(work:StationWork, explicit?:unknown):600|800 {
  const row=(work.next.entities["station-spec"] as SpecEntity).items.find(r=>r.option==="controlCabinet"&&r.quantity>0);
  const planned=readCabinetDimensions(row?.cabinetDimensions);
  if(planned)return planned.widthMm;
  const item=work.resources.components?.items.find(c=>c.id===row?.equipmentId);
  const cabinet=work.resources.cabinets?.find(c=>c.id===row?.equipmentId) as {widthMm?:number}|undefined;
  const smart=work.resources.smartCabinets?.find(c=>c.id===row?.equipmentId);
  const width=numeric(componentField(item,"widthMm")??componentField(item,"Ширина, мм")??cabinet?.widthMm
    ??smart?.enclosureDimensions?.match(/^\s*(\d+)\s*[xх×]/i)?.[1]);
  if(width===600||width===800)return width;
  // Explicit node input fills missing source data; it cannot contradict a
  // supported width already present in the pinned cabinet catalogue.
  return width===null&&(explicit===600||explicit===800)?explicit:600;
}
