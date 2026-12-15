import type { CollectorCatalog, CollectorConfiguration } from "./collector-calculations";
import type { PumpPort } from "./pump-ports";
import type { SpecItem, ValveConnection } from "./project-config";
import type { AssemblyComponent } from "./suction-catalog";
import { UNION_CATALOG_ID } from "./threaded-union-card";
import { componentPressureLimit } from "./suction-pressure";
import { itemDn, price, lineSpecParts } from "./line-spec-parts";
import { flangeStack } from "./line-joint-stack";
import { vibrationBoltSeat } from "./vibration-fasteners";
import { jointFlangeThickness } from "./joint-flange-dimensions";
import { selectLineInsertion, selectLineReducer } from "./line-insertion";
import { vibrationExecution } from "./vibration-dimensions";
import { adoptPumpMatingFlange, installedPumpFlange } from "./pump-mating-flange";
import { fourOfEightInsertionNote, fourOfEightVibrationNote, pumpVibrationDrilling, sameDrillingCircle, vibrationDrilling, type Drilling } from "./pump-vibration-drilling";
import { insertionPumpDrilling } from "./insertion-pump-drilling";

import { isReonVibration, REON_VIBRATION_SERIES } from "./reon-vibration";
import { isDendorValve, type FlangeValveBrand } from "./reon-valves";

export function selectVibrationCompensator(items: AssemblyComponent[], dn: number, pn: number, connection: ValveConnection, pumpDrilling?: Drilling, brand?: FlangeValveBrand) {
  if (connection === "flanged" && brand === "reon") {
    const item = pn === 16 ? items.find(candidate => isReonVibration(candidate) && itemDn(candidate) === dn && vibrationExecution(candidate, pn)) : undefined;
    return item ? { item, price: price(item), pn } : undefined;
  }
  return items.filter(item => !isReonVibration(item) && item.catalogId === "компенсаторы" && itemDn(item) === dn &&
    (connection !== "flanged" || brand !== "dendor" || isDendorValve(item)) &&
    (connection === "flanged" ? /фланцев/i : /резьб|муфтов/i).test(item.family))
    .flatMap(item => {
      const pnPrices = item.prices.filter(entry => /\bPN\s*\d+/i.test(entry.label));
      const selectedPrice = pnPrices.length
        ? pnPrices.find(entry => new RegExp(`\\bPN\\s*${pn}(?!\\d)`, "i").test(entry.label) && entry.currency === "RUB" && entry.amount > 0 && Number.isFinite(entry.amount))?.amount
        : price(item);
      const rating = componentPressureLimit(item)?.bar;
      if (selectedPrice == null || !Number.isFinite(selectedPrice) || selectedPrice <= 0 || (!pnPrices.length && (!rating || rating < pn))) return [];
      return [{ item, price: selectedPrice, pn: pnPrices.length ? pn : rating! }];
    }).sort((a, b) => {
      const rank = (candidate: typeof a) => {
        if (!pumpDrilling) return 0;
        const d = vibrationDrilling(candidate.item,candidate.pn);
        return d && sameDrillingCircle(pumpDrilling,d) && d.holes === pumpDrilling.holes ? 0 : 1;
      };
      return rank(a)-rank(b) || a.pn-b.pn || a.price-b.price || a.item.id.localeCompare(b.item.id);
    })[0];
}

export function selectThreadedUnion(items: AssemblyComponent[], dn: number, pn: number) {
  return items.find(item => {
    if (item.catalogId !== UNION_CATALOG_ID && item.catalogId !== "ответные-части") return false;
    const end = (label: string) => item.fields.find(f => f.headerPath.at(-1) === label)?.value;
    return itemDn(item) === dn && end("Резьба со стороны насоса") === "НР" &&
      (end("Резьба с другой стороны") ?? end("Резьба со стороны ниппеля")) === "ВР" && (componentPressureLimit(item)?.bar ?? 0) >= pn;
  });
}

// LD Pride fitting passport, "Ниппель НР/НР". These catalogue IDs also carry the 3D mounting data.
const straightNippleRows = new Map([
  [15, { id: "резьбовые-фитинги-001-r0216", pn: 40 }],
  [20, { id: "резьбовые-фитинги-001-r0217", pn: 40 }],
  [25, { id: "резьбовые-фитинги-001-r0218", pn: 40 }],
  [32, { id: "резьбовые-фитинги-001-r0219", pn: 25 }],
  [40, { id: "резьбовые-фитинги-001-r0220", pn: 25 }],
  [50, { id: "резьбовые-фитинги-001-r0221", pn: 25 }],
]);

export function selectStraightThreadedNipple(items: AssemblyComponent[], dn: number, pn: number) {
  const row = straightNippleRows.get(dn);
  if (!row || pn > row.pn) return undefined;
  const item = items.find(item => item.id === row.id && item.catalogId === "резьбовые-фитинги" && itemDn(item) === dn &&
    /^Ниппель (?:прямой )?латунный НР\/НР.*\bLD Pride\b/i.test(item.family));
  return item && (componentPressureLimit(item)?.bar ?? row.pn) >= pn ? item : undefined;
}

type Assembly = {
  parts: ReturnType<typeof lineSpecParts>;
  database: { items: AssemblyComponent[] };
  catalog: CollectorCatalog;
  collector: CollectorConfiguration;
  port: PumpPort;
  valveDn: number;
  connection: ValveConnection;
  pn: number;
  count: number;
  prefix: string;
  title: string;
  flangeValveBrand?: FlangeValveBrand;
  pumpId?: string;
  pumpSide?: "inlet" | "outlet";
  pumpSeat?: NonNullable<ReturnType<typeof import("./pump-flange-seat").pumpFlangeSeat>>;
  pumpGrid?: ReturnType<typeof import("./pump-flange-seat").pumpJointDrilling>;
};

/** RF products are straight and equal-DN. Change DN on the flanged side
 * with a separate calculated reducer, joined by one gasket/bolt set. */
function mixedDiameterAssembly(args: Assembly, purpose: "pump-transition" | "after-vibration") {
  const { parts, port: p, valveDn: v, connection, pn, count, prefix, title } = args;
  const threadedPump = p.connection === "threaded", jointDn = threadedPump ? p.dn : v;
  const ends = threadedPump
    ? [{ fromDn: p.dn, toDn: p.dn, fromConnection: p.connection, toConnection: "flanged" as const },
      { fromDn: p.dn, toDn: v, fromConnection: "flanged" as const, toConnection: connection }]
    : [{ fromDn: p.dn, toDn: v, fromConnection: p.connection, toConnection: "flanged" as const },
      { fromDn: v, toDn: v, fromConnection: "flanged" as const, toConnection: connection }];
  const insertions = ends.map((need, index) => {
    const role = `${prefix}-mixed-${index === 0 ? "first" : "second"}-insertion`;
    const row = parts.insertion(role, need.fromDn === need.toDn ? `Вставка РФ DN${jointDn}` : `Переходная вставка DN${need.fromDn}–${need.toDn}`,
      count, `${title} · переход DN и смена типа соединения отдельными изделиями · PN${pn}`, { ...need, pn, purpose });
    if (need.fromConnection === "flanged") parts.flanges(`${role}-from-flange`, need.fromDn, pn, count, row, "from");
    if (need.toConnection === "flanged") parts.flanges(`${role}-to-flange`, need.toDn, pn, count, row, "to");
    return row;
  });
  parts.gasket(`${prefix}-mixed-joint-gasket`, jointDn, pn, count);
  parts.fasteners(`${prefix}-mixed-joint-fasteners`, jointDn, pn, count, {
    gaskets: 1, thickness: 0,
    flangeThickness: flangeStack(parts.insertionEndThickness(insertions[0], "to"), parts.insertionEndThickness(insertions[1], "from")),
    source: "Стык переходной и прямой РФ вставок; толщины концов из выбранных расчётных изделий",
  });
  return insertions[0];
}

/** Connections are described outward from the pump on either side, not by flow direction. */
export function addPumpVibrationAssembly(args: Assembly): number {
  const { parts, database, catalog, collector, port: p, valveDn: v, connection, pn, count, prefix, title } = args;
  const { add, gasket, flanges, fasteners } = parts;
  const pumpDrilling = args.pumpSide && p.connection === "flanged" ? pumpVibrationDrilling(args.pumpId,args.pumpSide) : undefined;
  const selected = selectVibrationCompensator(database.items, p.dn, pn, p.connection,pumpDrilling,args.flangeValveBrand);
  const drilling = selected && vibrationDrilling(selected.item,selected.pn);
  const fourOfEight = pumpDrilling?.holes === 4 && drilling?.holes === 8 && sameDrillingCircle(pumpDrilling,drilling);
  const detail = `${title} · DN${p.dn} · PN${pn} · непосредственно на патрубке насоса · от насоса: насос → виброкомпенсатор → ${p.dn === v ? "прямая" : "переходная"} вставка → арматура`;
  const reon = p.connection === "flanged" && args.flangeValveBrand === "reon";
  const name = reon ? `Виброкомпенсатор ${REON_VIBRATION_SERIES} DN${p.dn}` : undefined;
  const row = add(`${prefix}-vibration-compensator`, selected?.item.family ?? name ?? `Виброкомпенсатор ${p.connection === "flanged" ? "фланцевый" : "резьбовой"} DN${p.dn}`, count,
    detail, selected?.item, "шт.", selected?.price ?? undefined, selected ? `База комплектующих: ${selected.item.id}; выбрано исполнение PN${selected.pn}.` : `Нет подходящего виброкомпенсатора DN${p.dn} PN${pn} с ${p.connection === "flanged" ? "фланцевым" : "резьбовым"} присоединением к насосу. Исполнение и цену уточнить.`);
  row.option = "vibrationCompensators";
  row.selectedPn = selected?.pn;
  if (fourOfEight) {
    row.details += ` · ${fourOfEightVibrationNote}`;
    row.description += ` ${fourOfEightVibrationNote}`;
    row.technicalNotes = [...(row.technicalNotes ?? []),fourOfEightVibrationNote];
  }
  const mounting = selected && vibrationExecution(selected.item, selected.pn);
  if (mounting) {
    row.details += mounting.status === "confirmed" ? ` · монтажная длина ${mounting.lengthMm} мм` : " · монтажная длина требует уточнения";
    row.description += ` ${mounting.reason} ${mounting.source}`;
    if (mounting.status !== "confirmed") row.status = "clarify";
  }

  const mountingJoints = (insertion: SpecItem) => { if (p.connection === "flanged") {
    const gasketCount = mounting?.separateGasket === false || (reon && !selected) ? 0 : 1;
    if (gasketCount) {
      gasket(`${prefix}-vibration-pump-gasket`, p.dn, pn, count);
      gasket(`${prefix}-vibration-insertion-gasket`, p.dn, pn, count);
    } else if (mounting?.sealingSource) row.description += ` ${mounting.sealingSource}`;
    const pump = args.pumpSeat ?? parts.pumpFlangeReference(p.dn, pn, insertion);
    const pumpSide = vibrationBoltSeat(selected?.item, mounting, p.dn, pn, "left");
    const insertionSide = vibrationBoltSeat(selected?.item, mounting, p.dn, pn, "right");
    let end = parts.insertionEndThickness(insertion, "from", true);
    if (!insertion.insertionAssembly && !insertion.insertionRequirement?.design) {
      const stock = jointFlangeThickness(database, collector.material, p.dn, pn, undefined, undefined, undefined, true);
      if (!stock.warnings.length && stock.thicknessMm !== null) end = stock.thicknessMm / 2;
    }
    fasteners(`${prefix}-vibration-pump-fasteners`, p.dn, pn, count,
      { gaskets: gasketCount, thickness: 0, flangeThickness: flangeStack(pump.thickness, pumpSide.grip), holes: drilling?.holes ?? args.pumpSeat?.holes, pumpSeat: args.pumpSeat?.pumpSeat,
        pumpDrilling:args.pumpGrid, mateCircle:drilling?.circle, pumpThickness:pump.thickness,
        allowance: [pumpSide.allowance,fourOfEight ? fourOfEightVibrationNote : undefined].filter(Boolean).join(" · "),
        source: `Стык насос — виброкомпенсатор. ${pump.source} ${pumpSide.source} ${fourOfEight ? fourOfEightVibrationNote : ""}` });
    fasteners(`${prefix}-vibration-insertion-fasteners`, p.dn, pn, count,
      { gaskets: gasketCount, thickness: 0, flangeThickness: flangeStack(insertionSide.grip, end), allowance: insertionSide.allowance,
        source: `Стык виброкомпенсатор — вставка. ${insertionSide.source} ${end === null ? "Размер конца вставки не подтверждён." : `Со стороны вставки принято ${end} мм до опоры крепежа.`}` });
  } };
  const need={fromDn:p.dn,toDn:v,fromConnection:p.connection,toConnection:connection,pn,purpose:"after-vibration" as const};

  if (p.connection !== connection) {
    if (p.dn !== v) {
      mountingJoints(mixedDiameterAssembly(args, "after-vibration"));
      return 2;
    }
    // A rigid RF insertion bridges unlike connections after the compensator.
    const flangeDn = p.connection === "flanged" ? p.dn : v, threadDn = p.connection === "threaded" ? p.dn : v;
    const insertion=parts.insertion(`${prefix}-after-vibration-insertion`, `Вставка РФ DN${flangeDn} — резьба DN${threadDn}`, count,
      `${title} · виброкомпенсатор → вставка РФ → арматура · PN${pn}`,need);
    flanges(`${prefix}-after-vibration-insertion-flange`, flangeDn, pn, count,insertion,p.connection==="flanged"?"from":"to");
    mountingJoints(insertion);
    // Threaded pump: pump/compensator + compensator/RF.
    // Flanged pump: RF/valve + valve/collector (check/ball connections added by discharge).
    return 2;
  }

  if (p.connection === "threaded") {
    const part = database.items.find(item => item.catalogId === "сгоны-резьба" && itemDn(item) === p.dn &&
      !item.fields.some(f => f.headerPath.at(-1) === "Назначение" && f.value === "Резьбовой конец вставки") &&
      (collector.material === "aisi304" ? /AISI\s*304/i : /(?:Сталь|Ст)\s*20/i).test(item.family) &&
      (componentPressureLimit(item)?.bar ?? Infinity) >= pn);
    parts.insertion(`${prefix}-after-vibration-insertion`, `Вставка резьбовая НР-НР DN${p.dn}`, count,
      `${title} · виброкомпенсатор → вставка → арматура · PN${pn}`,need,part);
    return 4; // pump/compensator, compensator/insertion, insertion/valve, valve/collector
  }

  if (p.dn !== v) {
    const reducer = selectLineReducer(database.items, catalog, collector.material, p.dn, v, pn, parts.reducerGeometry);
    const insertion=parts.insertion(`${prefix}-reducer`, `Переходная вставка с фланцами DN${v}–${p.dn}`, count,
      `${title} · виброкомпенсатор → переходная вставка → арматура · PN${pn}`,need,reducer);
    flanges(`${prefix}-reducer-small-flange`, p.dn, pn, count,insertion,"from");
    flanges(`${prefix}-reducer-large-flange`, v, pn, count,insertion,"to");
    mountingJoints(insertion);
  } else {
    const insertion = selectLineInsertion(database.items, p.dn, pn, collector.material);
    const selectedInsertion=parts.insertion(`${prefix}-after-vibration-insertion`, `Вставка ФФ DN${p.dn}–${p.dn}`, count,
      `${title} · виброкомпенсатор → прямая вставка → арматура · PN${pn}`,need,insertion.item);
    flanges(`${prefix}-after-vibration-insertion-flanges`, p.dn, pn, 2 * count,selectedInsertion);
    mountingJoints(selectedInsertion);
  }
  return 0;
}

/** Account for the selected rigid insertion after any preferred flange adoption. */
export function addPumpInsertionJoint(args: Assembly, insertion: SpecItem) {
  const { parts, database, port: p, pn, count, prefix } = args;
  const execution = insertion.insertionAssembly && installedPumpFlange(insertion.insertionAssembly);
  const drilling = insertionPumpDrilling(insertion, database);
  const pumpDrilling = args.pumpSide ? pumpVibrationDrilling(args.pumpId, args.pumpSide) : undefined;
  const fourOfEight = pumpDrilling?.holes === 4 && drilling?.holes === 8 && sameDrillingCircle(pumpDrilling, drilling);
  if (fourOfEight) {
    insertion.details += ` · ${fourOfEightInsertionNote}`;
    insertion.description += ` ${fourOfEightInsertionNote}`;
    insertion.technicalNotes = [...(insertion.technicalNotes ?? []), fourOfEightInsertionNote];
  }
  const mate = parts.pumpFlangeReference(p.dn, pn, insertion, !!args.pumpSeat);
  const pump = args.pumpSeat ?? mate;
  const mateThickness = insertion.equipmentId ? mate.thickness : null;
  const mateSource = args.pumpSeat && (mateThickness === null ? "Размер ответного фланца вставки требует уточнения." : `Со стороны вставки до опоры крепежа ${mateThickness} мм.`);
  parts.gasket(`${prefix}-pump-gasket`, p.dn, pn, count);
  parts.fasteners(`${prefix}-pump-fasteners`, p.dn, pn, count, {
    gaskets: 1, thickness: 0, flangeThickness: flangeStack(pump.thickness, mateThickness),
    holes: drilling?.holes ?? execution?.holes ?? args.pumpSeat?.holes, pumpSeat:args.pumpSeat?.pumpSeat,
    pumpDrilling:args.pumpGrid, mateCircle:drilling?.circle, pumpThickness:pump.thickness,
    allowance: fourOfEight ? fourOfEightInsertionNote : undefined,
    source: ["Стык насос — вставка.", pump.source, mateSource, drilling?.source ?? execution?.source, fourOfEight && fourOfEightInsertionNote].filter(Boolean).join(" "),
  });
}

/** Pump-to-first-valve composition is shared by suction and discharge specifications.
 * Their rows are also the sole input to the 3D mounting chain. */
export function addPumpConnectionAssembly(args: Assembly & { vibration: boolean; terminal: "valve" | "check"; pumpId?: string }): number {
  if (args.vibration) return addPumpVibrationAssembly(args);
  const { parts, database, catalog, collector, port: p, valveDn: v, connection, pn, count, prefix, title, terminal } = args;
  const { add, flanges } = parts;
  const need={fromDn:p.dn,toDn:v,fromConnection:p.connection,toConnection:connection,pn,purpose:"pump-transition" as const};
  const pumpInsertionJoint = (insertion: SpecItem) => {
    adoptPumpMatingFlange(insertion, args.pumpId);
    addPumpInsertionJoint(args, insertion);
  };
  if (p.connection === "threaded" && connection === "threaded") {
    const part = selectThreadedUnion(database.items, v, pn);
    add(`${prefix}-union`, part?.family ?? `Сгон разъёмный (американка) НР/ВР DN${v}`, count,
      `${title} · DN${v} · PN${pn} · НР к патрубку насоса, ВР к ниппелю`, part);
    const nipple = selectStraightThreadedNipple(database.items, v, pn);
    add(`${prefix}-pump-nipple`, `Ниппель прямой латунный НР/НР DN${v}`, count, `${title} · американка → ниппель → ${terminal === "check" ? "обратный клапан" : "шаровой кран"} · PN${pn}`, nipple);
    // The union seals internally with its own ring. Count external thread joints only.
    return 4;
  }
  if (p.connection !== connection) {
    if (p.dn !== v) {
      const first = mixedDiameterAssembly(args, "pump-transition");
      if (p.connection === "flanged") pumpInsertionJoint(first);
      return p.connection === "flanged" ? 2 : 1;
    }
    const flangeDn = p.connection === "flanged" ? p.dn : v, threadDn = p.connection === "threaded" ? p.dn : v;
    const insertion=parts.insertion(`${prefix}-adapter`, `Вставка РФ DN${flangeDn} — резьба DN${threadDn}`, count,
      `${title} · PN${pn} · ${p.connection === "threaded" ? "развёрнута резьбой к насосу" : "фланцем к насосу"}`,need);
    flanges(`${prefix}-adapter-flange`, flangeDn, pn, count,insertion,p.connection==="flanged"?"from":"to");
    if (p.connection === "flanged") {
      pumpInsertionJoint(insertion);
      return 2;
    }
    return 1;
  }
  // Matching flanged faces are joined directly; the pump supplies its own flange.
  // Valve gaskets and its bolt stack are emitted once by the caller.
  if (p.dn === v) return 0;
  const reducer = selectLineReducer(database.items, catalog, collector.material, p.dn, v, pn, parts.reducerGeometry);
  const insertion=parts.insertion(`${prefix}-reducer`, `Переход с фланцами DN${v}–${p.dn}`, count,
    `${title} · насос → переход → арматура · PN${pn} · ${collector.material}`,need,reducer);
  flanges(`${prefix}-pump-flange`, p.dn, pn, count,insertion,"from");
  flanges(`${prefix}-${terminal}-flange`, v, pn, count,insertion,"to");
  pumpInsertionJoint(insertion);
  return 0;
}
