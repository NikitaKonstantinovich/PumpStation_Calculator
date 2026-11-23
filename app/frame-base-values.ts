export type FrameBaseValues = {
  verticalMinClearGapMm?: number;
  verticalWidthFactor?: number;
  verticalPumpSuctionOffsetMm?: number;
  verticalStandHoleClearanceMm?: number;
  verticalTankChannelGapMm?: number;
};
export const VERTICAL_PUMP_SUCTION_OFFSET_LIMIT_MM = 1000;
export const DEFAULT_FRAME_BASE_VALUES: Required<FrameBaseValues> = {
  verticalMinClearGapMm: 50, verticalWidthFactor: 1.8, verticalPumpSuctionOffsetMm: 50,
  verticalStandHoleClearanceMm: 70, verticalTankChannelGapMm: 150,
};
export const frameBaseValues = (value?: FrameBaseValues): Required<FrameBaseValues> => ({
  verticalMinClearGapMm: value?.verticalMinClearGapMm ?? DEFAULT_FRAME_BASE_VALUES.verticalMinClearGapMm,
  verticalWidthFactor: value?.verticalWidthFactor ?? DEFAULT_FRAME_BASE_VALUES.verticalWidthFactor,
  verticalPumpSuctionOffsetMm: value?.verticalPumpSuctionOffsetMm ?? DEFAULT_FRAME_BASE_VALUES.verticalPumpSuctionOffsetMm,
  verticalStandHoleClearanceMm: value?.verticalStandHoleClearanceMm ?? DEFAULT_FRAME_BASE_VALUES.verticalStandHoleClearanceMm,
  verticalTankChannelGapMm: value?.verticalTankChannelGapMm ?? DEFAULT_FRAME_BASE_VALUES.verticalTankChannelGapMm,
});

export function validateFrameBaseValues(value: unknown): string[] {
  if (value === undefined) return [];
  const frame = value && typeof value === "object" && !Array.isArray(value) ? value as Partial<FrameBaseValues> : undefined;
  const gap = frame?.verticalMinClearGapMm, factor = frame?.verticalWidthFactor, errors: string[] = [];
  if (!frame || gap !== undefined && !(Number.isFinite(gap) && gap > 0 && gap <= 10000))
    errors.push("Рама: минимальный зазор между швеллерами должен быть больше 0 и не более 10000 мм.");
  if (factor !== undefined && !(typeof factor === "number" && Number.isFinite(factor) && factor > 0 && factor <= 10))
    errors.push("Рама: коэффициент ширины должен быть больше 0 и не более 10.");
  const offset = frame?.verticalPumpSuctionOffsetMm;
  if (offset !== undefined && !(typeof offset === "number" && Number.isFinite(offset) && Math.abs(offset) <= VERTICAL_PUMP_SUCTION_OFFSET_LIMIT_MM))
    errors.push("Рама: смещение вертикальных насосов должно быть от -1000 до 1000 мм.");
  for (const [distance, label] of [
    [frame?.verticalStandHoleClearanceMm, "от оси отверстия стойки ШУ до поперечного швеллера"],
    [frame?.verticalTankChannelGapMm, "между швеллерами насоса и бака"],
  ] as const)
    if (distance !== undefined && !(Number.isFinite(distance) && distance >= 0 && distance <= 10000))
      errors.push(`Рама: расстояние ${label} должно быть от 0 до 10000 мм.`);
  return errors;
}
