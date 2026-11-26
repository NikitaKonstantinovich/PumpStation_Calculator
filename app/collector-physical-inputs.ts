import { collectorDateValidity, collectorCalculationDate } from "./collector-validity";
import type { CollectorCardState, CollectorsEntity } from "./collector-project";
import type { ProjectConfig, SpecEntity, SpecItem } from "./project-config";

// Keep the fabrication configuration, calculated BOM, material, fasteners,
// dimensions and status. Only the database receipt's commercial envelope and
// its verification timestamps are omitted. The graph still exports the entire card.
export function collectorValidity(cards:Partial<CollectorsEntity> | undefined) {
  return [cards?.suction,cards?.discharge].map(c=>c ?
    [collectorDateValidity(c.calculationConfirmedAt),collectorDateValidity(c.database?.priceUpdatedAt)].join("/") : "").join("|");
}
function physicalCard(card: CollectorCardState) {
  return {...card, calculationConfirmedAt:collectorDateValidity(collectorCalculationDate(card)),
    database:card.database && {code:card.database.code,id:card.database.id}};
}
function physicalRow(row: SpecItem) {
  const collector = row.option === "suctionCollector" || row.option === "dischargeCollector";
  const frame = row.generatedBy === "station" && row.assemblyRole?.startsWith("frame/");
  const markup = row.option === "markup" || row.section === "markup";
  return {...row, ...(collector || markup ? {price:row.price == null ? row.price : true} : {}),
    ...(frame || markup ? {sourceFingerprint:undefined} : {}),
    ...(row.elevationCollectorAdjustment ? {elevationCollectorAdjustment:{...row.elevationCollectorAdjustment,originalPrice:undefined}} : {})};
}
export function physicalProject(project: ProjectConfig) {
  const spec = project.entities["station-spec"] as SpecEntity | undefined;
  const collectors = project.entities["station-collectors"] as CollectorsEntity | undefined;
  return {...project, project:{id:project.project.id}, entities:{...project.entities,
    ...(spec && {"station-spec":{...spec,items:spec.items.map(physicalRow),
      frameCalculation:spec.frameCalculation && {...spec.frameCalculation,sourceFingerprint:undefined},
      markupCalculation:undefined}}),
    ...(collectors && {"station-collectors":{...collectors,suction:physicalCard(collectors.suction),discharge:physicalCard(collectors.discharge)}})
  }};
}
