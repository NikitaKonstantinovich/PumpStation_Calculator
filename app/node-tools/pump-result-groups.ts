import type { Pump } from "../pump-catalog";
import type { PumpRow } from "./pump-nodes";

const normalized = (value: unknown) => typeof value === "string" ? value.normalize("NFKC").replace(/\s+/g, "").toUpperCase() : "";

/** Group display rows, retaining every factory article and its selection proof. */
export function groupPumpResults(rows: readonly PumpRow[]): PumpRow[][] {
  const groups = new Map<string, PumpRow[]>();
  for (const row of rows) {
    const p = row.item.pump, designation = normalized(p.execution || p.model);
    // A missing identity is not evidence that two unknown records are the same.
    const key = row.modelId && designation && normalized(p.manufacturer)
      ? JSON.stringify([row.modelId, normalized(p.manufacturer), normalized(p.series), designation, p.type, p.medium,
        p.power, row.frequencyHz, p.speedRpm, row.curveSetId])
      : JSON.stringify([row.variantId]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()];
}

export function pumpVariantLabel(pump: Pump): string {
  const parts: string[] = [];
  const efficiency = pump.electric?.efficiencyClass, current = pump.electric?.currentA, seal = pump.materials?.sealCode;
  if (typeof efficiency === "string" && efficiency.trim()) parts.push(efficiency);
  if (typeof current === "number" && Number.isFinite(current)) parts.push(`${current.toLocaleString("ru")} А`);
  if (typeof seal === "string" && seal.trim()) parts.push(`упл. ${seal}`);
  parts.push(pump.article ? `арт. ${pump.article}` : pump.id);
  return parts.join(" · ");
}

export function pumpResultTableRows(rows: readonly PumpRow[], selectedVariantId: string | null) {
  const compact = (row: PumpRow) => ({
    ...Object.fromEntries(Object.entries(row).filter(([key]) => !["item", "candidate"].includes(key))),
    variantLabel: pumpVariantLabel(row.item.pump),
  });
  return groupPumpResults(rows).map(group => ({
    ...compact(group.find(row => row.variantId === selectedVariantId) ?? group[0]),
    ...(group.length > 1 ? { variantOptions: group.map(compact) } : {}),
  }));
}
