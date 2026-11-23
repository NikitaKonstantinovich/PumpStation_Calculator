import { matchesCollectorConfiguration, type CollectorConfiguration } from "./collector-calculations";
import type { CollectorCardState } from "./collector-project";

export const COLLECTOR_VALIDITY_DAYS = 30;
export const COLLECTOR_VALIDITY_MS = COLLECTOR_VALIDITY_DAYS * 24 * 60 * 60 * 1000;

/** Utility and SMART use the same single-circuit collector calculation. */
export function matchesCollectorPricingConfiguration(fingerprint: string | undefined, configuration: CollectorConfiguration): boolean {
  if (matchesCollectorConfiguration(fingerprint, configuration)) return true;
  if (!fingerprint || !["utility", "smart"].includes(configuration.stationType)) return false;
  try {
    const saved = JSON.parse(fingerprint) as CollectorConfiguration;
    return ["utility", "smart"].includes(saved.stationType) &&
      matchesCollectorConfiguration(JSON.stringify({ ...saved, stationType: configuration.stationType }), configuration);
  } catch { return false; }
}

/** Opening a project never renews its calculation or database price. */
export function collectorDateValidity(date: string | undefined, now = Date.now()): "current" | "expired" | "unknown" {
  if (date === undefined) return "unknown";
  const timestamp = Date.parse(date);
  return Number.isFinite(timestamp) && timestamp <= now && now - timestamp < COLLECTOR_VALIDITY_MS ? "current" : "expired";
}

export function collectorCalculationDate(card: CollectorCardState): string | undefined {
  if (card.calculationConfirmedAt) return card.calculationConfirmedAt;
  // Old projects already have a dated, server-verified database receipt.
  const saved = card.database;
  return saved?.configuration && card.calculation && matchesCollectorPricingConfiguration(card.calculation.fingerprint, saved.configuration)
    ? saved.priceUpdatedAt : undefined;
}

export function collectorCatalogCurrent(version: string, current: string | undefined, date: string | undefined, now = Date.now()): boolean {
  const validity = collectorDateValidity(date, now);
  return validity === "current" || validity === "unknown" && (!current || version === current);
}
