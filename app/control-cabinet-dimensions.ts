import type { SettingsEntity } from "./project-config";

export type CabinetDimensions = { heightMm: 600 | 800 | 1000; widthMm: 600 | 800 };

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

export function readCabinetDimensions(value?: CabinetDimensions): CabinetDimensions | undefined {
  return value && [600, 800].includes(value.widthMm) && [600, 800, 1000].includes(value.heightMm) ? value : undefined;
}
