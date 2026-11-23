import catalog from "../data/reon-vibration-catalog.json";
import models from "../data/reon-vibration-models.json";
import type { AssemblyComponent } from "./suction-catalog";
import type { VibrationExecution } from "./vibration-dimensions";

const family = "Виброкомпенсатор резиновый фланцевый РЕОН RSV12-EU · EPDM";
export const REON_VIBRATION_SERIES = "РЕОН RSV12-EU";
export const isReonVibration = (item: AssemblyComponent) => /^reon:rsv12-eu-dn\d+$/.test(item.id) && item.family === family;
const modelByDn = new Map(models.rows.map(model => [model.dn, model]));
export const reonVibrationFlangeMounts = Object.fromEntries(models.rows.map(model => [model.sourceHash, model.mounts]));

const entries = catalog.rows.map(row => {
  const source = `${catalog.source}?oid=${row.oid}`;
  const cad = modelByDn.get(row.dn);
  const lengthMm = cad?.lengthMm ?? row.lengthMm;
  const differsFromPassport = Math.abs(lengthMm - row.lengthMm) > .01;
  const item: AssemblyComponent = {
    id: `reon:rsv12-eu-dn${row.dn}`, catalogId: "компенсаторы", family,
    sourceSheet: "Каталог РЕОН",
    fields: Object.entries({
      DN: `DN${row.dn}`, PN: "PN16", Производитель: "РЕОН", Артикул: row.article, "Материал корпуса": "EPDM",
      "Материал фланца": "Ст20", "Монтажная длина PN16, мм": lengthMm,
      ...(differsFromPassport ? { "Монтажная длина по паспорту, мм": row.lengthMm } : {}),
      "Внешний диаметр фланца, мм": row.outerMm, "Диаметр окружности отверстий, мм": row.boltCircleMm,
      "Число отверстий": row.holes, "Диаметр отверстия, мм": row.holeMm, "Масса, кг": row.massKg,
      Источник: source, Паспорт: catalog.passport,
    }).map(([column, value]) => ({ column, value, headerPath: [column] })),
    prices: row.priceRub === null ? [] : [{ label: "PN16 / Цена РЕОН, ₽", amount: row.priceRub, currency: "RUB" }],
  };
  const execution: VibrationExecution = {
    pn: 16, status: "confirmed", lengthMm, candidateLengthsMm: [lengthMm], source: catalog.passport,
    reason: cad
      ? `Монтажная длина между уплотнительными торцами по STEP ${cad.source}.${differsFromPassport ? ` По паспорту — ${row.lengthMm} мм.` : ""}`
      : "Монтажная длина по паспорту РЕОН.",
    separateGasket: false,
    sealingSource: "По п. 11 инструкции РЕОН стык уплотняет выступ EPDM, дополнительная прокладка не требуется.",
    ...(cad ? { cad } : {}),
  };
  return [item.id, { item, execution }] as const;
});
const byId = new Map(entries);
export const reonVibrationItems = entries.map(([, { item }]) => item);
export function reonVibrationExecution(item: AssemblyComponent): VibrationExecution | undefined {
  const entry = byId.get(item.id);
  if (entry?.item.family !== item.family || item.catalogId !== "компенсаторы") return undefined;
  const dn = item.fields.find(field => field.headerPath.at(-1) === "DN")?.value;
  return dn === entry.item.fields.find(field => field.headerPath.at(-1) === "DN")?.value ? entry.execution : undefined;
}
