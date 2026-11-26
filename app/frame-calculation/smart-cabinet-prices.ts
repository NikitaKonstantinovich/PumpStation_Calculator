import offers from "../../data/smart-cabinet-fastener-prices.json";
import fasteners from "../../data/frame-fasteners-import.json";
import type { ComponentItem } from "../component-database-types";
import { componentField, componentPrice, numeric } from "./components";

const key = (name: string) => name.toLowerCase().replace(/\s+/g, "")
  .replace(/m(?=\d)/g, "м").replace(/[хx](?=\d)/g, "×").replace(/8,8/g, "8.8");
const offersByName = new Map(offers.offers.map(offer => [key(offer.name), offer]));
const rivetReference = fasteners.items.find(item => item.id === "frame-hardware-rivkle-23301060055")!;
const rivetIds = new Set(["23301060030", "23301060055", "23301060080"].map(n => "frame-hardware-rivkle-" + n));
const nameOf = (item: ComponentItem) => String(componentField(item, "Наименование") ?? componentField(item, "Название") ?? item.family);

function retailOffer(item: ComponentItem) {
  const offer = offersByName.get(key(nameOf(item)));
  if (!offer) return;
  // Suppliers price an exact length, finish and strength grade. Reject
  // contradictory dimensional fields even if the name matches the quote.
  const length = componentField(item, "Длина болта, мм") ?? componentField(item, "Длина, мм");
  const lengthMm = offer.name.match(/М6×(\d+)/)?.[1];
  if (lengthMm && numeric(length) !== Number(lengthMm)) return;
  const outer = componentField(item, "Наружный диаметр, мм");
  if (outer != null && offer.name.startsWith("Шайба") && numeric(outer) !== (offer.article === "DIN125-6" ? 12 : 18)) return;
  return offer;
}

export function sameSmartFastener(a: ComponentItem, b: ComponentItem): boolean {
  if (a.id === b.id) return true;
  if (![a, b].every(item => item.catalogId === "метизы" && numeric(componentField(item, "Диаметр резьбы, мм")) === 6)) return false;
  const offer = retailOffer(a);
  return !!offer && offer === retailOffer(b);
}

function approvedRivetReference(items: ComponentItem[]) {
  const workbookRow = items.find(item => item.id === "метизы-004-r0120" && item.catalogId === "метизы" &&
    numeric(componentField(item, "Диаметр резьбы, мм")) === 6 && /закл[её]пка резьбовая [мm]6$/i.test(nameOf(item)));
  if (workbookRow && componentPrice(workbookRow) !== null) return workbookRow;
  const copies = items.filter(item => {
    if (item.catalogId !== "метизы" || !rivetIds.has(item.id) || numeric(componentField(item, "Диаметр резьбы, мм")) !== 6 || componentPrice(item) === null) return false;
    const source = componentField(item, "FRAME_PRICE_SOURCE") as {sheet?:string;cell?:string;rule?:string} | undefined;
    return source?.sheet === "Метизы" && source.cell === "H120" && source.rule?.includes("BRALO того же диаметра");
  });
  return copies.find(item => item.id === rivetReference.id) ?? copies[0] ?? rivetReference;
}

function withPrice(item: ComponentItem, amount: number, description: string, source: object): ComponentItem {
  return {...item, prices: [{label: "Цена, руб./шт.", currency: "RUB", amount}, ...item.prices],
    fields: [...item.fields.filter(f => ![f.column, f.headerPath.at(-1)].some(k => k === "Источник цены" || k === "FRAME_PRICE_SOURCE")),
      {column: "Источник цены", headerPath: ["Источник цены"], value: description},
      {column: "FRAME_PRICE_SOURCE", headerPath: ["FRAME_PRICE_SOURCE"], value: source}]};
}

/** Price the selected SMART mounting hardware without modifying the pinned catalogue. */
export function withSmartFastenerPrices(items: ComponentItem[]): ComponentItem[] {
  const rivet = approvedRivetReference(items);
  return items.map(item => {
    if (item.catalogId !== "метизы" || numeric(componentField(item, "Диаметр резьбы, мм")) !== 6 || componentPrice(item) !== null) return item;
    if (rivetIds.has(item.id) && nameOf(item).endsWith("RIVKLE " + item.id.slice(-11))) {
      const imported = rivet === rivetReference;
      const recorded = componentField(rivetReference, "FRAME_PRICE_SOURCE") as {rule: string};
      const origin = imported ? "reference-import" : "project-catalogue";
      const amount = componentPrice(rivet)!;
      const source = {...(imported ? recorded : {sheet: "Метизы", cell: "H120", rule: recorded.rule}),
        origin, componentId: rivet.id, unit: "шт.", currency: "RUB", amount};
      const description = `Калькулятор по ОБВЯЗКЕ.xlsm · Метизы!H120 · ${recorded.rule}. ` +
        `${imported ? "Импорт исходной книги" : "Цена из каталога проекта"} · ${amount} ₽/шт.`;
      return withPrice(item, amount, description, source);
    }
    const offer = retailOffer(item);
    if (!offer) return item;
    const source = {supplier: offers.supplier, brand: offers.brand, article: offer.article, url: offer.url,
      checked: offers.checked, basis: offers.basis, unit: "шт.", currency: offers.currency, amount: offer.rubPerPiece};
    return withPrice(item, offer.rubPerPiece,
      `${offers.supplier}, ${offers.brand} ${offer.article}. ${offers.basis} ${offer.rubPerPiece} ₽. Проверено ${offers.checked}. ${offer.url}`, source);
  });
}
