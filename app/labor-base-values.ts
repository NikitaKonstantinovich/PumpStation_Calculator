export type LaborBand = { upToKg: number; coefficient: number };
export type LaborBaseValues = { hoursPerCoefficient: number; hourlyRateRub: number; bands: LaborBand[] };
export const DEFAULT_LABOR_BASE_VALUES: LaborBaseValues = {
  hoursPerCoefficient: 4,
  hourlyRateRub: 900,
  bands: [
    { upToKg: 20, coefficient: 1 }, { upToKg: 30, coefficient: 1.1 },
    { upToKg: 50, coefficient: 1.2 }, { upToKg: 70, coefficient: 1.35 },
    { upToKg: 100, coefficient: 1.5 }, { upToKg: 150, coefficient: 2 },
    { upToKg: 200, coefficient: 3.5 }, { upToKg: 400, coefficient: 4 },
    ...Array.from({ length: 10 }, (_, i) => ({ upToKg: 600 + i * 200, coefficient: 4.5 + i * 0.5 })),
  ],
};
export const laborBaseValues = (value?: LaborBaseValues): LaborBaseValues => structuredClone(value ?? DEFAULT_LABOR_BASE_VALUES);
export function validateLaborBaseValues(value: unknown): string[] {
  if (value === undefined) return [];
  if (!value || typeof value !== "object" || Array.isArray(value)) return ["Трудозатраты: некорректные настройки."];
  const v = value as LaborBaseValues, errors: string[] = [];
  if (!Number.isFinite(v.hoursPerCoefficient) || v.hoursPerCoefficient <= 0)
    errors.push("Трудозатраты: трудоёмкость при K = 1 должна быть больше 0 чел·ч.");
  if (!Number.isFinite(v.hourlyRateRub) || v.hourlyRateRub < 0)
    errors.push("Трудозатраты: стоимость 1 чел·ч должна быть неотрицательным числом.");
  if (!Array.isArray(v.bands) || !v.bands.length || v.bands.length > 200) return [...errors, "Трудозатраты: задайте от 1 до 200 диапазонов массы."];
  let previous = 0;
  for (const [i, band] of v.bands.entries()) {
    if (!band || !Number.isFinite(band.upToKg) || band.upToKg <= previous)
      errors.push(`Трудозатраты, строка ${i + 1}: верхние границы массы должны возрастать, начиная с значения больше 0 кг.`);
    if (!band || !Number.isFinite(band.coefficient) || band.coefficient <= 0)
      errors.push(`Трудозатраты, строка ${i + 1}: коэффициент должен быть больше 0.`);
    previous = band?.upToKg;
  }
  return errors;
}
