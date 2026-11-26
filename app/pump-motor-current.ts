import type { Pump } from "./pump-catalog";

const POWER_FACTOR = 0.87;
const THREE_PHASE_VOLTAGE = 380;
const positive = (value: number) => Number.isFinite(value) && value > 0 ? value : null;
const numeric = (value: unknown) => typeof value === "number" ? positive(value) :
  typeof value === "string" && /^\s*\d+(?:[.,]\d+)?\s*[аaвv]?\s*$/i.test(value)
    ? positive(Number.parseFloat(value.trim().replace(",", "."))) : null;

// Printed ratings can pair voltages and currents, e.g. 3×220–230Δ/380–400Y and 4.2/2.43 A.
function windingVoltages(value: unknown): number[] {
  return String(value ?? "").replace(/\([^)]*\)/g, "").replace(/^\s*[13]\s*[xх×~]\s*/i, "")
    .split("/").filter(part => !/гц|hz/i.test(part)).map(part => Number(part.match(/^\s*(\d+(?:[.,]\d+)?)/)?.[1]?.replace(",", ".")))
    .filter(voltage => Number.isFinite(voltage) && voltage > 0);
}
const closestVoltage = (voltages: number[], target: number) => voltages.reduce((best, value, i) =>
  Math.abs(value - target) < Math.abs(voltages[best] - target) ? i : best, 0);

function printedCurrent(value: unknown, voltages: number[], mode: number) {
  const currents = String(value ?? "").split("/").map(numeric);
  if (currents.length === 1) return currents[0];
  if (voltages.length === currents.length) return currents[mode];
  return positive(Math.max(...currents.map(a => a ?? 0)));
}

export function pumpMotorCurrent(pump: Pump) {
  const e = pump.electric ?? {};
  const voltageText = [e.voltageV, e.voltage_v, e["Номинальное напряжение"], e["Напряжение, В"], e["Напряжение"], pump.voltage]
    .find(value => windingVoltages(value).length > 0);
  const voltages = windingVoltages(voltageText);
  const mode = closestVoltage(voltages, THREE_PHASE_VOLTAGE);
  let voltage = voltages[mode];
  let phases = Number.parseInt(String(e.phaseCount ?? e.phase_count ?? e["Фазность"] ?? String(voltageText ?? "").match(/^\s*([13])\s*[xх×~]/i)?.[1]), 10);
  const ratings = Array.isArray(e.ratings) ? e.ratings : [];
  const modes = ratings.flatMap(r => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return [];
    return [{ voltage: numeric(r.voltageV), current: numeric(r.currentA), phases: numeric(r.phaseCount) }];
  });
  const target = voltage ?? THREE_PHASE_VOLTAGE;
  const rated = modes.filter(r => r.voltage !== null)
    .sort((a, b) => Math.abs(a.voltage! - target) - Math.abs(b.voltage! - target) ||
      Number(b.current !== null) - Number(a.current !== null))[0] ??
    modes.sort((a, b) => (b.current ?? 0) - (a.current ?? 0))[0];
  if (rated?.voltage) voltage = rated.voltage;
  if (rated?.phases) phases = rated.phases;
  const current = rated?.current ?? [e.currentA, e.current_a, e["Номинальный ток"], e["Ток, А"]]
    .map(value => printedCurrent(value, voltages, mode)).find(value => value !== null);
  if (current) return { currentA: current, source: "catalog" as const, voltageV: voltage ?? null };
  const power = numeric(pump.power) ?? numeric(e.powerKw);
  if (power === null) return null;
  if (phases !== 1 && phases !== 3) phases = voltage && voltage >= 200 && voltage <= 250 ? 1 : 3;
  voltage ??= phases === 1 ? 220 : THREE_PHASE_VOLTAGE;
  const estimated = power * 1000 / ((phases === 3 ? Math.sqrt(3) : 1) * voltage * POWER_FACTOR);
  return positive(estimated) ? { currentA: estimated, source: "power" as const, voltageV: voltage } : null;
}
