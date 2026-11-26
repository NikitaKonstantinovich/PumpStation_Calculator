import source from "../data/etm-electrical-kit.json";
import type { ComponentCatalog, ComponentField, ComponentItem, ComponentsDatabase } from "./component-database-types";

export const electricalKitCatalog: ComponentCatalog = {
  id: "station-electrical-kit", name: "Сборочный комплект электрики", groupId: "control",
};

type Quote = {
  id: string; designation: string; unit: string; code: string; productName: string;
  manufacturer: string; article: string; saleUnit: string; unitsPerSale: number; retailRub: number | null;
};

export const electricalComponentId = (id: string) => "etm-kit:" + id;

function component(quote: Quote): ComponentItem {
  const fields: ComponentField[] = [];
  const field = (column: string, title: string, value: unknown) => {
    if (value != null && value !== "") fields.push({ column, headerPath: [title], value });
  };
  const unitPrice = quote.retailRub != null && quote.retailRub > 0 && quote.unitsPerSale > 0
    ? Number((quote.retailRub / quote.unitsPerSale).toFixed(6)) : null;
  field("designation", "Исполнение в спецификации", quote.designation);
  field("product", "Наименование ЭТМ", quote.productName);
  field("manufacturer", "Производитель", quote.manufacturer);
  field("article", "Артикул производителя", quote.article);
  field("etmCode", "Код ЭТМ", quote.code);
  field("unit", "Единица спецификации", quote.unit);
  field("saleUnit", "Единица продажи ЭТМ", quote.saleUnit);
  field("unitsPerSale", "Единиц спецификации в единице продажи", quote.unitsPerSale);
  field("retailRub", "Розничная цена ЭТМ за единицу продажи, ₽", quote.retailRub);
  field("priceStatus", "Основание цены", unitPrice !== null ? "Розничная цена ЭТМ без скидки" : "Розничная цена не опубликована");
  field("source", "Источник", "https://www.etm.ru/cat/nn/" + quote.code);
  field("checkedOn", "Дата проверки ЭТМ", source.checkedOn);
  return { id: electricalComponentId(quote.id), catalogId: electricalKitCatalog.id, family: quote.designation, fields,
    prices: unitPrice === null ? [] : [{ label: "Розничная цена ЭТМ за " + quote.unit, amount: unitPrice, currency: "RUB" }] };
}

export const electricalKitComponents = source.items.map(component);

/** Pre-existing project snapshots predate this catalogue. Keep their other prices and any already pinned kit intact. */
export function withElectricalKitCatalog(database: ComponentsDatabase): ComponentsDatabase {
  if (database.catalogs.some(c => c.id === electricalKitCatalog.id)) return database;
  const existing = new Set(database.items.map(i => i.id));
  const items = [...database.items, ...electricalKitComponents.filter(i => !existing.has(i.id))];
  return { ...database, catalogs: [...database.catalogs, electricalKitCatalog], items,
    statistics: { componentRows: items.length, pricedComponentRows: items.filter(i => i.prices.length > 0).length } };
}
