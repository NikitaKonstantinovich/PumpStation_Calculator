export const DEFAULT_ASSEMBLY_MARKUP_COEFFICIENT = 0.3;
export const assemblyMarkupCoefficient = (value?: number): number => value === undefined ? DEFAULT_ASSEMBLY_MARKUP_COEFFICIENT : value;
export function validateAssemblyMarkupCoefficient(value: unknown): string[] {
  return value === undefined || typeof value === "number" && Number.isFinite(value) && value >= 0
    ? [] : ["Наценка: коэффициент должен быть неотрицательным конечным числом."];
}
