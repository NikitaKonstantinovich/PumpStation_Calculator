import { laborBaseValues, validateLaborBaseValues, type LaborBaseValues } from "./labor-base-values";
import { secondaryStationEnabled, type StationWork } from "./station-specification";
import type { InputEntity, SettingsEntity, SpecEntity, SpecItem } from "./project-config";
import { MAX_WORKING_PUMPS } from "./pump-counts";

export type LaborCircuit = { circuit: 1 | 2; pumpId: string | null; name: string; count: number | null; massKg: number | null; coefficient: number | null };
export type StationLaborResult = {
  version: 1; status: "ready" | "incomplete"; rules: LaborBaseValues; circuits: LaborCircuit[];
  weightedCount: number | null; hours: number | null; costRub: number | null; issues: string[]; fingerprint: string;
};
const n = (v: number) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 4 }).format(v);

export function calculateStationLabor(work: StationWork): StationLaborResult {
  const settings = work.next.entities["station-settings"] as SettingsEntity;
  const rules = laborBaseValues(settings.baseValues?.values.preferences.labor);
  const issues = validateLaborBaseValues(rules);
  const rulesValid = issues.length === 0;
  const circuits: LaborCircuit[] = ([1, ...(secondaryStationEnabled(settings) ? [2] : [])] as const).map(circuit => {
    const input = work.next.entities[circuit === 1 ? "system-input" : "system-input-2"] as InputEntity;
    const pump = work.resources.pumps?.find(p => p.id === input.selectedPumpId);
    const countValid = Number.isInteger(input.workingPumpCount) && input.workingPumpCount! >= 1 && input.workingPumpCount! <= MAX_WORKING_PUMPS &&
      Number.isInteger(input.reservePumpCount) && input.reservePumpCount! >= 0 && input.reservePumpCount! <= 3;
    const count = countValid ? input.workingPumpCount! + input.reservePumpCount! : null;
    const massKg = pump && Number.isFinite(pump.weightKg) && pump.weightKg! > 0 ? pump.weightKg! : null;
    const coefficient = rulesValid && massKg !== null ? rules.bands.find(b => massKg <= b.upToKg)?.coefficient ?? null : null;
    if (!countValid) issues.push(`Контур ${circuit}: не задано корректное количество рабочих и резервных насосов.`);
    if (!pump) issues.push(`Контур ${circuit}: насос не выбран или отсутствует в закреплённом каталоге.`);
    else if (massKg === null) issues.push(`Контур ${circuit}: масса одного насоса не задана.`);
    else if (coefficient === null && rulesValid) issues.push(`Контур ${circuit}: для массы ${n(massKg)} кг нет коэффициента трудозатрат; дополните таблицу.`);
    return { circuit: circuit as 1 | 2, pumpId: pump?.id ?? null, name: pump ? `${pump.manufacturer} ${pump.model}` : "Насос не выбран", count, massKg, coefficient };
  });
  const weightedCount = !issues.length ? circuits.reduce((sum, c) => sum + c.count! * c.coefficient!, 0) : null;
  const hours = weightedCount === null ? null : weightedCount * rules.hoursPerCoefficient;
  const cost = hours === null ? null : hours * rules.hourlyRateRub;
  if (cost !== null && (!Number.isFinite(cost) || cost > Number.MAX_SAFE_INTEGER / 100)) issues.push("Трудозатраты: результат превышает допустимый числовой диапазон.");
  return { version: 1, status: issues.length ? "incomplete" : "ready", rules, circuits,
    weightedCount, hours, costRub: issues.length || cost === null ? null : Math.round((cost + Number.EPSILON) * 100) / 100,
    issues, fingerprint: JSON.stringify(["station-labor-v1", settings.baseValues?.versions.preferences, rules, circuits]) };
}

export function applyStationLabor(work: StationWork): StationWork {
  const calculation = calculateStationLabor(work), spec = work.next.entities["station-spec"] as SpecEntity;
  const terms = calculation.circuits.map(c => `${c.count ?? "?"} × ${c.coefficient === null ? "?" : n(c.coefficient)}`).join(" + ");
  const formula = `(${terms}) × ${n(calculation.rules.hoursPerCoefficient)} чел·ч × ${n(calculation.rules.hourlyRateRub)} ₽/чел·ч`;
  const row: SpecItem = { position: "07", name: "Трудозатраты", section: "labor", option: "labor", assemblyRole: "station-labor", generatedBy: "station",
    quantity: 1, unit: "компл.", price: calculation.costRub,
    details: calculation.status === "ready" ? `${n(calculation.hours!)} чел·ч · ${formula} = ${n(calculation.costRub!)} ₽` : calculation.issues.join(" "),
    description: calculation.circuits.map(c => `Контур ${c.circuit}: ${c.name}; ${c.count ?? "?"} шт. (рабочие и резервные), масса одного насоса ${c.massKg === null ? "?" : n(c.massKg)} кг, K = ${c.coefficient === null ? "?" : n(c.coefficient)}`).join(". "),
    status: calculation.status === "ready" ? "selected" : "clarify", technicalStatus: calculation.status,
    technicalNotes: calculation.issues, sourceFingerprint: calculation.fingerprint };
  return { ...work, next: { ...work.next, entities: { ...work.next.entities, "station-spec": {
    ...spec, laborCalculation: calculation, items: [...spec.items.filter(i => !(i.generatedBy === "station" && (i.option === "labor" || i.assemblyRole === "station-labor"))), row],
  } } } };
}
