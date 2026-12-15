import { replaceFasteners, shippedFasteners } from "./fastener-cards";
import { reonValveItems } from "./reon-valves";
import { reonVibrationItems } from "./reon-vibration";
import { makeCollectorCatalog, type BindingCatalog } from "./collector-catalog";
import { suctionCatalogBase } from "./suction-catalog";
import { INSERTION_CATALOG_ID, INSERTION_CATALOG_NAME, UNION_CATALOG_ID, UNION_CATALOG_NAME, isReplacedBindingItem } from "./threaded-union-card";
import { shippedThreadedUnions } from "./threaded-unions";
import { pressureTransducerCatalog } from "./pressure-transducers";
import { LEGACY_NOMENCLATURE_CATALOG_ID, LEGACY_NOMENCLATURE_LABEL, routeNomenclature } from "./component-nomenclature";
import type { ComponentCatalog, ComponentGroupId, ComponentItem, ComponentsDatabase } from "./component-database-types";
import { withComponentMasses } from "./component-mass-catalog";
import { withFramePrices } from "./frame-calculation/catalog-prices";
import { withElectricalKitCatalog } from "./electrical-kit-catalog";
export type RawBindingDatabase = BindingCatalog & {
  catalogs: Array<{
    id: string;
    name: string;
  }>;
  items: ComponentItem[];
  statistics: {
    componentRows: number;
    pricedComponentRows: number;
  };
};
export type RawControlDatabase = {
  components: Array<{
    id: string;
    category: string;
    manufacturer: string | null;
    article: string | null;
    name: string;
    componentType: string | null;
    attributes: Record<string, unknown>;
    currentPrice: number | null;
    currency: string;
  }>;
  statistics: {
    components: number;
    pricedComponents: number;
  };
};
const METAL_CATALOGS = new Set(["металл", "метизы", "опоры", "кронштейны", "рама"]);
const bindingGroupFor = (catalogId: string): ComponentGroupId => catalogId === "работы" ? "services" : METAL_CATALOGS.has(catalogId) ? "metal" : "hydraulic";
export function assembleComponentDatabase(binding: RawBindingDatabase, control: RawControlDatabase, savedInsertions: ComponentItem[], unions = shippedThreadedUnions, fasteners = shippedFasteners): ComponentsDatabase {
  const categories = [...new Set(control.components.map(item => item.category))].sort((a, b) => a.localeCompare(b, "ru"));
  const controlCatalogs: ComponentCatalog[] = categories.map(category => ({
    id: `control:${category}`,
    name: category.replaceAll("_", " "),
    groupId: category === "Работы" ? "services" : "control"
  }));
  const controlItems: ComponentItem[] = control.components.map(item => ({
    id: item.id,
    catalogId: `control:${item.category}`,
    family: item.name,
    fields: [{
      column: "manufacturer",
      headerPath: ["Производитель"],
      value: item.manufacturer
    }, {
      column: "article",
      headerPath: ["Артикул"],
      value: item.article
    }, {
      column: "componentType",
      headerPath: ["Тип"],
      value: item.componentType
    }, ...Object.entries(item.attributes).map(([key, value]) => ({
      column: key,
      headerPath: [key],
      value
    }))],
    prices: typeof item.currentPrice === "number" && item.currentPrice > 0 ? [{
      label: "Актуальная цена",
      amount: item.currentPrice,
      currency: item.currency
    }] : []
  }));
  const saved = savedInsertions.map(item => item.catalogId === "ответные-части" && item.id.startsWith("calculated-insertion:")
    ? { ...item, catalogId: INSERTION_CATALOG_ID } : item);
  const bindingItems = replaceFasteners(binding.items.filter(item => !isReplacedBindingItem(item)), fasteners);
  const enriched = withComponentMasses(withFramePrices(pressureTransducerCatalog([...bindingItems, ...suctionCatalogBase, ...unions, ...reonValveItems, ...reonVibrationItems, ...saved, ...controlItems])).map(routeNomenclature));
  const items = replaceFasteners(enriched, fasteners);
  return withElectricalKitCatalog({
    fastenerCardsApplied:true,
    collectorCatalog: makeCollectorCatalog({...binding, items:bindingItems, fastenerCardsApplied:true}),
    catalogs: [...binding.catalogs.filter(catalog => ![UNION_CATALOG_ID, INSERTION_CATALOG_ID, "ответные-части"].includes(catalog.id)).map(catalog => ({
      ...catalog,
      groupId: bindingGroupFor(catalog.id)
    })), {
      id: UNION_CATALOG_ID,
      name: UNION_CATALOG_NAME,
      groupId: "hydraulic"
    }, {
      id: INSERTION_CATALOG_ID,
      name: INSERTION_CATALOG_NAME,
      groupId: "hydraulic"
    }, {
      id: LEGACY_NOMENCLATURE_CATALOG_ID,
      name: LEGACY_NOMENCLATURE_LABEL,
      groupId: "hydraulic"
    }, ...controlCatalogs],
    items,
    statistics: {
      componentRows: items.length,
      pricedComponentRows: items.filter(item => item.prices.length).length
    }
  });
}
