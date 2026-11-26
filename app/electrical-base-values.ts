// «Таблица кабелей.xlsx», листы ВВГнг-LS и ВВГЭНГ-LS, строки 17–31.
// Токи для четырёхжильных кабелей, включая исполнения FRLS соответствующего семейства.
export const PUMP_CABLE_SIZES = [
  { section: "4×1,5", plainA: 19, shieldedA: 19 },
  { section: "4×2,5", plainA: 25, shieldedA: 25 },
  { section: "4×4", plainA: 33, shieldedA: 33 },
  { section: "4×6", plainA: 42, shieldedA: 42 },
  { section: "4×10", plainA: 58, shieldedA: 58 },
  { section: "4×16", plainA: 78, shieldedA: 84 },
  { section: "4×25", plainA: 104, shieldedA: 112 },
  { section: "4×35", plainA: 127, shieldedA: 137 },
  { section: "4×50", plainA: 155, shieldedA: 167 },
  { section: "4×70", plainA: 196, shieldedA: 226 },
  { section: "4×95", plainA: 242, shieldedA: 280 },
  { section: "4×120", plainA: 280, shieldedA: 326 },
  { section: "4×150", plainA: 321, shieldedA: 373 },
  { section: "4×185", plainA: 369, shieldedA: 431 },
  { section: "4×240", plainA: 438, shieldedA: 512 },
] as const;

export type ConduitRule = { section: string; diameterMm: number | null; dn: number | null };
export type ElectricalBaseValues = { currentReserveA: number; frameCableLengthM: number; conduits: ConduitRule[] };

// Диаметры и гофра из таблицы соответствия. Пустой DN можно заполнить в базовых значениях.
const conduitSizes: [string, number | null, number | null][] = [
  ["4×1,5", 11.7, 20], ["4×2,5", 12.6, 25], ["4×4", 13, 25], ["4×6", 13.8, 25],
  ["4×10", 16.7, 32], ["4×16", 20.7, 32], ["4×25", 25.6, 40], ["4×35", null, null],
  ["4×50", 32, 50], ["4×70", 36.1, 63], ["4×95", 40.1, 63], ["4×120", null, null],
  ["4×150", null, null], ["4×185", null, null], ["4×240", null, null],
  ["2×0,5", 8.1, 20], ["1×2×0,5", 6.4, 20], ["3×2×0,5", 12.5, 20],
];
export function electricalBaseValues(value?: ElectricalBaseValues): ElectricalBaseValues {
  return value ? structuredClone(value) : {
    currentReserveA: 12, frameCableLengthM: 2,
    conduits: conduitSizes.map(([section, diameterMm, dn]) => ({ section, diameterMm, dn })),
  };
}

export function conduitForSection(rules: ConduitRule[], section: string | undefined) {
  const exact = rules.find(row => row.section === section);
  if (exact?.dn) return exact;
  const index = PUMP_CABLE_SIZES.findIndex(row => row.section === section);
  if (index < 0) return undefined;
  for (const size of PUMP_CABLE_SIZES.slice(index + 1)) {
    const larger = rules.find(row => row.section === size.section && row.dn);
    if (larger) return larger;
  }
}

export function validateElectricalBaseValues(value: unknown): string[] {
  if (value === undefined) return [];
  if (!value || typeof value !== "object") return ["Укажите базовые значения электрики."];
  const { currentReserveA, frameCableLengthM, conduits } = value as ElectricalBaseValues;
  const errors: string[] = [];
  if (!Number.isFinite(currentReserveA) || currentReserveA < 0) errors.push("Запас по току должен быть неотрицательным числом.");
  if (!Number.isFinite(frameCableLengthM) || frameCableLengthM <= 0) errors.push("Длина кабеля при ШУ на раме должна быть больше нуля.");
  const expected = new Set(conduitSizes.map(([section]) => section));
  if (!Array.isArray(conduits) || conduits.length !== expected.size) return [...errors, "Таблица гофры должна содержать все сечения кабелей."];
  for (const rule of conduits) {
    if (!rule || !expected.delete(rule.section)) { errors.push("В таблице гофры неизвестное или повторяющееся сечение."); continue; }
    if (rule.diameterMm !== null && !(Number.isFinite(rule.diameterMm) && rule.diameterMm > 0)) errors.push("Проверьте диаметр кабеля " + rule.section + ".");
    if (rule.dn !== null && !(Number.isSafeInteger(rule.dn) && rule.dn > 0)) errors.push("DN гофры для " + rule.section + " должен быть положительным целым числом.");
  }
  return errors;
}
