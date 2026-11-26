import type { SettingsEntity } from "./project-config";
import type { ControlCabinet } from "./control-cabinet-selection";
import type { SmartCabinet } from "./smart-cabinet-types";
import type { ComponentItem } from "./component-database-types";

export type CabinetDimensions = { heightMm: number; widthMm: number; depthMm?: number };

export const CABINET_SIZES = {
  "600x600": { heightMm: 600, widthMm: 600 },
  "800x600": { heightMm: 800, widthMm: 600 },
  "800x800": { heightMm: 800, widthMm: 800 },
  "1000x800": { heightMm: 1000, widthMm: 800 },
} as const satisfies Record<string, CabinetDimensions>;
export type CabinetSize = keyof typeof CABINET_SIZES;
export const parseCabinetSize = (value: unknown): CabinetSize | undefined =>
  typeof value === "string" && Object.hasOwn(CABINET_SIZES, value) ? value as CabinetSize : undefined;
export const cabinetSizeLabel = (size: CabinetSize) => size.replace("x", " × ") + " мм";
export const effectiveCabinetSize = (settings: SettingsEntity) =>
  settings.cabinetSize ?? parseCabinetSize(settings.baseValues?.values.preferences?.cabinetSize);
export const cabinetDimensionsLabel = (size: CabinetDimensions) => `${size.heightMm} × ${size.widthMm} мм (В × Ш)`;

export function controlCabinetDimensions(
  stationType: SettingsEntity["stationType"], pumpCount: number, powerKw: number | null,
): CabinetDimensions | undefined {
  if (powerKw === null || !Number.isFinite(powerKw) || powerKw < 0 || powerKw > 15) return;
  if (stationType === "utility" && Number.isInteger(pumpCount) && pumpCount >= 1 && pumpCount <= 3) {
    if (powerKw <= 5.5) return { heightMm: 600, widthMm: 600 };
    if (powerKw >= 7.5) return { heightMm: 800, widthMm: 800 };
  }
  if (stationType === "fire" || stationType === "combined") {
    return powerKw < 7.5 ? { heightMm: 800, widthMm: 600 } : { heightMm: 1000, widthMm: 800 };
  }
}

const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

export function readCabinetDimensions(value: unknown): CabinetDimensions | undefined {
  if (!value || typeof value !== "object") return;
  const { heightMm, widthMm, depthMm } = value as Partial<CabinetDimensions>;
  if (positive(heightMm) && positive(widthMm)) return { heightMm, widthMm, ...(positive(depthMm) ? { depthMm } : {}) };
}

/** SMART cabinet catalogues specify width × height × depth in millimetres. */
function smartDimensions(value: string): CabinetDimensions | undefined {
  const match = /^\s*(\d+)\s*[xх×]\s*(\d+)\s*[xх×]\s*(\d+)\s*(?:мм)?\s*$/i.exec(value);
  return match ? readCabinetDimensions({ widthMm:Number(match[1]), heightMm:Number(match[2]), depthMm:Number(match[3]) }) : undefined;
}

type CabinetFamily = ControlCabinet["type"] | "smart";
type Enclosure = { id: string; family: CabinetFamily; count: number; power: number; size: CabinetDimensions; documented: boolean };
type CabinetCatalogs = { cabinets: readonly ControlCabinet[] | null; smartCabinets: readonly SmartCabinet[] | null; components?: { items: readonly ComponentItem[] } };
type SizeSelection = { size: CabinetDimensions; note?: string };

function byLargestFace(a: CabinetDimensions, b: CabinetDimensions) {
  return b.heightMm * b.widthMm - a.heightMm * a.widthMm || b.heightMm - a.heightMm || b.widthMm - a.widthMm || (b.depthMm ?? 0) - (a.depthMm ?? 0);
}

/** Select the enclosure separately from the purchased cabinet and its price. */
export function projectCabinetDimensions(settings: SettingsEntity, count: number, power: number | null, equipmentId: string | undefined, catalogs: CabinetCatalogs): SizeSelection {
  const known: Enclosure[] = [];
  let ratedPower = power;
  const mountedSizes = new Map<string, CabinetDimensions>();
  const catalogIds = new Set([...(catalogs.cabinets ?? []), ...(catalogs.smartCabinets ?? [])].map(c => c.id));
  if (equipmentId) catalogIds.add(equipmentId);
  for (const item of catalogs.components?.items ?? []) {
    if (!catalogIds.has(item.id)) continue;
    const mount = item.fields.find(f => f.column === "FRAME_CHANNEL_MOUNTING" || f.headerPath.at(-1) === "FRAME_CHANNEL_MOUNTING")?.value;
    if (mount && typeof mount === "object" && "verified" in mount && mount.verified === true) {
      const size = readCabinetDimensions(mount);
      if (size) mountedSizes.set(item.id, size);
    }
  }
  for (const c of catalogs.cabinets ?? []) {
    const exact = mountedSizes.get(c.id) ?? readCabinetDimensions(c.cabinetDimensions) ?? readCabinetDimensions(c);
    const size = exact ?? controlCabinetDimensions(c.application, c.pumpCount, c.powerKw);
    if (c.id === equipmentId && positive(c.powerKw)) ratedPower = Math.max(ratedPower ?? 0, c.powerKw);
    if (size) known.push({ id:c.id, family:c.type, count:c.pumpCount, power:c.powerKw, size, documented:!!exact });
  }
  for (const c of catalogs.smartCabinets ?? []) {
    const size = mountedSizes.get(c.id) ?? smartDimensions(c.enclosureDimensions);
    const nominal = c.powerMaxKw ?? c.pumpPowerKw;
    if (c.id === equipmentId && positive(nominal)) ratedPower = Math.max(ratedPower ?? 0, nominal);
    if (size) known.push({ id:c.id, family:"smart", count:c.pumpCount, power:nominal, size, documented:true });
  }
  const mount = equipmentId ? mountedSizes.get(equipmentId) : undefined;
  if (mount) return { size:mount };
  const selected = known.find(c => c.id === equipmentId);
  if (selected && (selected.documented || (selected.count === count && selected.power === ratedPower))) return { size:selected.size };
  const standard = controlCabinetDimensions(settings.stationType, count, ratedPower);
  if (standard) return { size:standard };

  const family: CabinetFamily = settings.stationType === "smart" ? "smart" : settings.stationType === "utility" ? "bp" :
    settings.stationType === "fire" && settings.jockeyPump ? "fpj" : "fp";
  const next = ratedPower === null || !Number.isFinite(ratedPower) ? undefined : known.filter(c => c.count === count && c.power > ratedPower)
    .sort((a,b) => a.power - b.power || Number(b.family === family) - Number(a.family === family) || byLargestFace(a.size,b.size) || a.id.localeCompare(b.id))[0];
  if (next) return { size:next.size, note:`Габариты по ближайшему большему исполнению ${next.id} для ${count} нас. × ${next.power.toLocaleString("ru-RU")} кВт.` };
  const largest = [...Object.values(CABINET_SIZES), ...known.map(c => c.size)].sort(byLargestFace)[0];
  return { size:largest, note:"Для компоновки принят наибольший типоразмер корпуса из базы ШУ." };
}
