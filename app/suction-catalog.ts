import { LEGACY_NOMENCLATURE_CATALOG_ID, markLegacyNomenclature } from "./component-nomenclature";
import { shippedThreadedUnions } from "./threaded-unions";
import { UNION_CATALOG_ID } from "./threaded-union-card";
import { missingFlangeHardware } from "./flange-hardware";
import flangeHardwareStock from "../data/flange-hardware-supplement.json";
import { derivedFlangeRows } from "./flange-verification";
export type AssemblyComponent = { productCard?:"fastener"|"union"; tableId?: string; sourceSheet?: string; sourceRow?: number; id: string; catalogId: string; family: string; fields: Array<{ column: string; headerPath: string[]; value: unknown }>; prices: Array<{ label: string; amount: number; currency: string }>; calculatedInsertion?: import("./calculated-insertion").CalculatedInsertion };
export function withLineFlangeHardware(items: AssemblyComponent[], currentFasteners?:boolean): AssemblyComponent[] {
  const additional = missingFlangeHardware(items,currentFasteners);
  return derivedFlangeRows(items, [...items, ...additional], "lineHardware");
}
export function lineCatalogItems(database: { items: AssemblyComponent[]; catalogs?: { id: string }[]; fastenerCardsApplied?:boolean }) {
  // A raw workbook predates the union category. A current or pinned catalogue owns its selection, even when empty.
  const hasUnions = database.catalogs?.some(c => c.id === UNION_CATALOG_ID || c.id === "ответные-части")
    || database.items.some(item => item.catalogId === UNION_CATALOG_ID || item.id.startsWith("suction-table:union-"));
  return withLineFlangeHardware(hasUnions ? database.items : [...database.items, ...shippedThreadedUnions],database.fastenerCardsApplied);
}
export const insertionPrices: Record<number, number> = {65:4140,80:4140,100:4140,125:8000,150:16000,200:32000,250:50000};
const valtecCheckSource = "https://valtec.ru/catalog/reguliruyuschaya_armatura/obratnye_klapany/obratnyj_klapan_s_latunnym_zolotnikom_vt151n.html";
const valtecCheckPassport = "https://valtec.ru/document/technical/VT.151-0525.pdf";
// Use the lower pressure rating where the product card and passport differ.
const valtecChecks = [[15, 25, 582], [20, 25, 830], [25, 25, 1321], [32, 16, 2019], [40, 16, 2787], [50, 16, 4158]] as const;
const component = (id: string, family: string, dn: number, price: number | null, extra: Record<string, unknown> = {}): AssemblyComponent => ({
  id:`suction-table:${id}`, catalogId:LEGACY_NOMENCLATURE_CATALOG_ID, family,
  fields:Object.entries({DN:`DN${dn}`,PN:"PN16",Источник:"Таблица ответных частей пользователя",...extra}).map(([key,value])=>({column:key,headerPath:[key],value})),
  prices:price === null ? [] : [{label:"Цена из таблицы, ₽",amount:price,currency:"RUB"}],
});
export const libraryCheckId = (dn: number, pn: number) => `suction-table:check-library-${dn}-pn${pn}`;
const libraryChecks = [[25, 16], [25, 25], [32, 16], [40, 16], [65, 16]] as const;
export const suctionCatalogBase: AssemblyComponent[] = [
  ...flangeHardwareStock,
  ...Object.entries(insertionPrices).map(([dn,price])=>markLegacyNomenclature(component(`ff-${dn}`,`Вставка ФФ DN${dn}–${dn}`,Number(dn),price))),
  ...valtecChecks.map(([dn, pn, amount], index) => {
    const article = `VT.151.N.0${index + 4}`;
    return { ...component(`check-valtec-${dn}`, `Обратный клапан с латунным сердечником VALTEC ${article} ВР/ВР`, dn, amount, {
      PN: `PN${pn}`, Артикул: article, "Резьбовое соединение": "ВР/ВР", Источник: `${valtecCheckSource}; паспорт ${valtecCheckPassport}`,
    }), catalogId: "обратные-клапаны", prices: [{ label: "Латунь / Цена рекомендованная VALTEC, ₽ (13.11.2026)", amount, currency: "RUB" }] };
  }),
  ...libraryChecks.map(([dn, pn]) => ({
    ...component(`check-library-${dn}-pn${pn}`, `Клапан обратный с латунным сердечником ВР/ВР DN${dn} PN${pn}`, dn, null, {
      PN: `PN${pn}`, "Резьбовое соединение": "ВР/ВР", Источник: "Библиотека SolidWorks проекта",
    }), catalogId: "обратные-клапаны",
  })),
  ...[32, 40].map(dn => ({
    ...component(`check-010c-${dn}`, `Клапан обратный двухстворчатый межфланцевый DENDOR 010C DN${dn} · Синий`, dn, null, {
      PN: "PN10/16", "Строительная длина, мм": 43, Производитель: "DENDOR", Источник: "https://dendor.ru/re/010c.pdf",
    }), catalogId: "обратные-клапаны",
  })),
];

export const suctionCatalogItems: AssemblyComponent[] = [...suctionCatalogBase, ...shippedThreadedUnions];
