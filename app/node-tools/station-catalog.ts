import { makeField, type NodeType } from "../engineering/schema";
import type { Step } from "../engineering/engine";
import { velocityRulesFor, type AppliedBaseValues } from "../base-values";
import type { ComponentItem, ComponentsDatabase } from "../component-database-types";
import type { CollectorCatalog } from "../collector-calculations";
import type { ControlCabinet } from "../control-cabinet-selection";
import type { SmartCabinet } from "../smart-cabinet-types";
import type { ToolContext, ToolProgram, Values } from "./schema";
import { reonValveItems } from "../reon-valves";
import { reonVibrationItems } from "../reon-vibration";
import { withComponentMasses } from "../component-mass-catalog";
import { withElectricalKitCatalog } from "../electrical-kit-catalog";
import { withCollectorThreadEnds } from "../collector-threaded-outlets";
import { derivedFlangeRows } from "../flange-verification";
import { withCollectorGalvanizedFlanges, withCollectorReonValveBolts } from "../collector-catalog";


export type StationCatalogResources = {
  id: string;
  sourceId: "station_catalog";
  components: ComponentsDatabase;
  cabinets: ControlCabinet[];
  smartCabinets: SmartCabinet[];
  collectorCatalog: CollectorCatalog;
  baseSettings: AppliedBaseValues;
};
export const usesStationCatalog = (program: ToolProgram) => Object.values(program.plans).some(plan => plan.steps.some(step => step.operation === "engineering.catalog"));
export function stationCatalogNodeTypes(): NodeType[] {
  return [{ id: "engineering.catalog", name: "Справочники комплектации", category: "Данные и правила", description: "Закреплённый снимок комплектующих, шкафов, коллекторов и базовых правил. Обновляется явно вместе с источниками продукта.", operation: "engineering.catalog", formulas: {}, fields: [
    ...[["resources", "Справочники комплектации", "stationCatalogResources"], ["components", "Комплектующие", "componentsDatabase"], ["catalog", "Каталог коллекторов", "collectorCatalog"], ["baseSettings", "Базовые правила проекта", "baseSettings"]].map(([key, name, meaning]) => ({ ...makeField(key, name, "object", meaning), direction: "output" as const })),
    { ...makeField("issues", "Проверки источника", "array", "diagnostics"), direction: "output" }
  ] }];
}
const reonComponents = withComponentMasses([...reonValveItems, ...reonVibrationItems]);

const legacyBlueValve = (item: ComponentItem) =>
  item.id.startsWith("reon:rsv811-blue-dn") && item.family.endsWith("синий корпус по заказу");

function withReonComponents(resource: StationCatalogResources): StationCatalogResources {
  const pinned = resource.components.items;
  let items: ComponentItem[];
  if (!pinned.some(item => item.id.startsWith("reon:"))) {
    items = [...pinned, ...reonComponents];
  } else {
    if (!pinned.some(legacyBlueValve)) return resource;
    items = pinned.map(item => {
      if (!legacyBlueValve(item)) return item;
      const redId = item.id.replace("-blue-", "-red-");
      const red = pinned.find(other => other.id === redId) ?? reonValveItems.find(other => other.id === redId);
      const prices = item.prices.length ? item.prices : red?.prices ?? item.prices;
      return { ...item, family: item.family.replace(/ по заказу$/, ""), prices };
    });
  }
  return {
    ...resource,
    components: {
      ...resource.components,
      items,
      statistics: { componentRows: items.length, pricedComponentRows: items.filter(item => item.prices.length > 0).length }
    }
  };
}

const collectorCatalogs = new WeakMap<StationCatalogResources, CollectorCatalog>();

export function executeStationCatalog(step: Step, _values: Values, context: ToolContext): Values | undefined {
  if (step.operation !== "engineering.catalog") return undefined;
  const resource = context.resources?.station_catalog;
  if (!resource) return { resources: null, components: null, catalog: null, baseSettings: null, issues: [{ key: "", node: step.id, severity: "warning", message: "Справочники комплектации не загружены. Обновите источники продукта." }] };
  const station = withReonComponents(resource);
  let collectorCatalog = collectorCatalogs.get(resource);
  if (!collectorCatalog) {
    const pinned = resource.collectorCatalog ?? resource.components.collectorCatalog;
    const flanges = withCollectorGalvanizedFlanges(withCollectorThreadEnds(pinned, resource.components.items), resource.components);
    collectorCatalog = withCollectorReonValveBolts(flanges, station.components);
    collectorCatalogs.set(resource, collectorCatalog);
  }
  const components = withElectricalKitCatalog(collectorCatalog === station.components.collectorCatalog ? station.components : { ...station.components, collectorCatalog });
  derivedFlangeRows(resource.components.items, components.items, "station");
  const resolved = components === station.components && collectorCatalog === station.collectorCatalog ? station : { ...station, components, collectorCatalog };
  return { resources: resolved, components: resolved.components, catalog: resolved.collectorCatalog, baseSettings: resolved.baseSettings, issues: [] };
}

export async function loadStationCatalog(id?: string, base?: Record<string, string>, signal?: AbortSignal): Promise<StationCatalogResources> {
  const query = new URLSearchParams();
  if (id) query.set("snapshot", id);
  if (base) query.set("base", JSON.stringify(base));
  const response = await fetch("/api/node-station-catalog?" + query, { cache: "no-store", signal });
  const data = await response.json() as { error?: string; snapshot?: StationCatalogResources };
  if (!response.ok) throw Error(data.error || "Не удалось загрузить справочники комплектации");
  validateStationCatalog(data.snapshot);
  if (id && data.snapshot.id !== id) throw Error("Источник вернул другой снимок справочников");
  if (base && JSON.stringify(Object.entries(base).sort()) !== JSON.stringify(Object.entries(data.snapshot.baseSettings.versions).sort())) throw Error("Базовые правила источника не соответствуют запрошенной версии");
  return data.snapshot;
}
export function validateStationCatalog(value: unknown): asserts value is StationCatalogResources {
  const s = value as StationCatalogResources | null;
  if (!s || s.sourceId !== "station_catalog" || !/^[a-f0-9]{64}$/.test(s.id) || !Array.isArray(s.components?.items) || !Array.isArray(s.components?.catalogs) || !Array.isArray(s.cabinets) || !Array.isArray(s.smartCabinets) || !s.collectorCatalog?.version || !s.baseSettings?.versions || !Array.isArray(velocityRulesFor(s.baseSettings.values, "collectors")) || !Array.isArray(velocityRulesFor(s.baseSettings.values, "valves"))) throw Error("Некорректный снимок справочников комплектации");
}
