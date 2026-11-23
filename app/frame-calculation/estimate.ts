import type { Pump } from "../pump-catalog";
import { resolvePumpSpatial } from "../model-editor/pump-spatial";
import { preparedPumpCadModel } from "../model-editor/prepared-pump-cad";
import { FRAME_LENGTHS } from "./catalog";
import { positive, type PumpInput, type PumpPlan, type Rules, type TankInput } from "./types";

export type FrameEstimate = { lengthMm: number; widthMm: number; note: string };

export function pumpPlan(pump: Pump | undefined): PumpPlan | undefined {
  if (!pump) return undefined;
  // Use source dimensions rather than the 3D preview's placeholder bounds.
  const { dimensionsMm: [length, width] } = resolvePumpSpatial(pump).info;
  const { overall_length, overall_width } = pump.dimensions ?? {};
  const rowMm = width ?? (positive(overall_width) ? overall_width : null);
  const depthMm = length ?? (positive(overall_length) ? overall_length : null);
  if (rowMm !== null || pump.type !== "horizontal_multistage" || pump.catalogSource !== "pump_catalog_v2") return { rowMm, depthMm };
  const profile = preparedPumpCadModel(pump)?.profile;
  const cadWidth = profile && resolvePumpSpatial(pump, profile).info.dimensionsMm[1];
  return positive(cadWidth) ? { rowMm: Number(cadWidth.toFixed(3)), depthMm, widthFromCad: true } : { rowMm, depthMm };
}

export function pumpRowEnvelope<T extends { count: number }>(
  pumps: T[], maxCount: number, width: (pump: T) => number | null | undefined,
  spacing: (pump: T, previous: T, index: number, ordinal: number) => number | null | undefined,
): { spanMm: number; count: number } | null {
  let axis = 0, min = Infinity, max = -Infinity, count = 0;
  let previous: T | undefined;
  for (const pump of pumps) {
    const rowWidth = width(pump);
    if (!positive(rowWidth) || !Number.isInteger(pump.count) || pump.count < 1 || pump.count > maxCount) return null;
    for (let index = 0; index < pump.count; index++, count++) {
      if (previous) {
        const step = spacing(pump, previous, index, count);
        if (!positive(step)) return null;
        axis += step;
      }
      min = Math.min(min, axis - rowWidth / 2);
      max = Math.max(max, axis + rowWidth / 2);
      previous = pump;
    }
  }
  return count ? { spanMm: max - min, count } : null;
}

export function estimateBentFrame(pumps: PumpInput[], tank: TankInput | null, rules: Rules, cabinetSeparate: boolean): FrameEstimate | null {
  const row = pumpRowEnvelope(pumps, 20, p => p.plan?.rowMm ?? (p.mounting?.verified ? p.mounting.bounds.maxX - p.mounting.bounds.minX : null),
    (p, previous) => Math.max(p.spacingMm ?? 0, previous.spacingMm ?? 0));
  if (!row) return null;
  const mounting = tank?.mounting?.verified ? tank.mounting : null;
  const tankSpace = mounting ? Math.max(rules.tankBodyGapMm, rules.tankFootGapMm) + mounting.bounds.maxX - mounting.bounds.minX : 0;
  const frontMargin = cabinetSeparate ? rules.endMarginMm : rules.firstStandX + rules.firstPumpGap;
  const lengthMm = FRAME_LENGTHS.find(length => length >= row.spanMm + tankSpace + Math.max(frontMargin, rules.endMarginMm) + rules.endMarginMm);
  if (!lengthMm) return null;
  const cadPumps = [...new Set(pumps.filter(p => p.plan?.widthFromCad).map(p => p.name))];
  return { lengthMm, widthMm: rules.widthMm, note: "Предварительный подбор гнутой заготовки по габаритам насосов и межосевому шагу." +
    (cadPumps.length ? ` Поперечный габарит по справочным STEP: ${cadPumps.join(", ")}.` : "") +
    (tank && !mounting ? " Площадка под бак уточняется." : "") };
}

export const estimatedFrameMounting = {
  id: "frame/mounting-pending", role: "mounting-pending", name: "Комплектация креплений рамы — уточнить",
  quantity: 1, unitMassKg: null, unitPriceRub: null,
  source: "После добавления монтажной сетки нужно рассчитать отверстия, крепёж и проверить опоры.",
};
