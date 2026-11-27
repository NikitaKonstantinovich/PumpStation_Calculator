import { collectorCalculationDate, collectorCatalogCurrent } from "../collector-validity";
import {
  activeCircuits, matchesCollectorConfiguration, pumpCount, positive, secondaryAllowed,
  type CollectorCatalog,
} from "../collector-calculations";
import type { CollectorCardState, CollectorsEntity } from "../collector-project";
import type { ProjectConfig } from "../project-config";

// One litre of water is taken as one kilogram.
const tubeLitres = (diameterMm: number, lengthMm: number) => Math.PI * (diameterMm / 2) ** 2 * lengthMm / 1e6;

function collectorVolumeLitres(card: CollectorCardState, catalog: CollectorCatalog): number | null {
  const { configuration, calculation } = card;
  if (!configuration || !calculation || card.status === "stale" ||
      !matchesCollectorConfiguration(calculation.fingerprint, configuration) ||
      !collectorCatalogCurrent(calculation.catalogVersion, card.currentCatalogVersion, collectorCalculationDate(card)) ||
      !positive(calculation.lengthMm) ||
      secondaryAllowed(configuration) && !configuration.secondary) return null;

  const pipe = (role: string) => {
    const id = calculation.bom.find(row => row.role === role)?.componentId;
    const item = catalog.components.find(row => row.id === id && (row.kind === "pipe" || row.kind === "threadEnd"));
    return item && positive(item.innerDiameter) && positive(item.outerDiameter) && item.innerDiameter < item.outerDiameter
      ? { inner: item.innerDiameter, outer: item.outerDiameter, length: item.lengthMm } : null;
  };
  const main = pipe("collector-pipe");
  if (!main) return null;
  let litres = tubeLitres(main.inner, calculation.lengthMm);
  for (const [index, circuit] of activeCircuits(configuration).entries()) {
    const role = `branch${index + 1}`, end = pipe(`${role}-pipe`);
    const extended = calculation.bom.some(row => row.role === `${role}-extension`);
    const branch = extended ? pipe(`${role}-extension`) : end;
    const length = calculation.branchLengthsMm[index], count = pumpCount(circuit);
    if (!branch || !positive(length) || !positive(circuit.working) || !Number.isInteger(circuit.working) ||
        circuit.reserve === null || !Number.isInteger(circuit.reserve) || circuit.reserve < 0 || branch.outer > main.outer) return null;
    // Branch lengths start on the main axis. Use the inner wall at the branch
    // axis as the start of the water column so the main bore is counted once.
    const offset = configuration.eccentric ? (main.outer - branch.outer) / 2 : 0;
    const wettedLength = length - Math.sqrt((main.inner / 2) ** 2 - offset ** 2);
    if (!positive(wettedLength)) return null;
    if (extended) {
      if (!end || !positive(end.length) || wettedLength <= end.length) return null;
      litres += count * (tubeLitres(branch.inner, wettedLength - end.length) + tubeLitres(end.inner, end.length));
    } else litres += count * tubeLitres(branch.inner, wettedLength);
  }
  return litres;
}

export function stationCollectorWaterKg(project: ProjectConfig, catalog: CollectorCatalog | undefined): number | null {
  const collectors = project.entities["station-collectors"] as CollectorsEntity;
  if (!catalog) return null;
  const suction = collectorVolumeLitres(collectors.suction, catalog);
  const discharge = collectorVolumeLitres(collectors.discharge, catalog);
  return suction === null || discharge === null ? null : suction + discharge;
}
