import { engineeringOperation, registerOperation } from "./engineering/runtime";
import { INSTRUMENT_CONNECTION_REVISION, isAcceptedInstrumentFitting, acceptInstrumentFitting } from "./instrument-connection";
import { addFirePumpInstruments, FIRE_PUMP_INSTRUMENTS_REVISION } from "./fire-pump-instruments";
import { baseConfigurationIdentity } from "./base-values";
import type { DnEntity, InputEntity, ProjectConfig, SettingsEntity, SpecItem } from "./project-config";
import type { CollectorsEntity } from "./collector-project";
import { calculateCollector, secondaryAllowed, type CollectorCatalog } from "./collector-calculations";
import { checkInletPressure, dischargeHydraulics, pressureCheckWarning, type InletPressureCheck } from "./dn-defaults";
import { pressureChecksEnabled, withoutPressureChecks } from "./pressure-check-policy";
import { resolvePumpPortData } from "./pump-ports";
import { componentPressureLimit } from "./suction-pressure";
import { suctionCatalogItems, withLineFlangeHardware, type AssemblyComponent } from "./suction-catalog";
import { field, number, itemDn, itemName, lineSpecParts, type JointStack } from "./line-spec-parts";
import fastenerReference from "./suction-fasteners.json";
import { selectDischargeInstruments } from "./suction-instruments";
import { addPumpConnectionAssembly, selectStraightThreadedNipple, selectThreadedUnion } from "./line-vibration";
import { cdmPumpDrilling, pumpFlangeSeat } from "./pump-flange-seat";
import { PUMP_LINE_RULES_REVISION, selectLineInsertion as selectDischargeInsertion } from "./line-insertion";
import { flangeStack, equipmentFlangeThickness } from "./line-joint-stack";
import { jointFlangeThickness } from "./joint-flange-dimensions";
import { waferFastenerLength, valveFlangeGrip } from "./wafer-fastener-length";
import type { Pump } from "./pump-catalog";
import { DISCHARGE_INSTRUMENT_PRESSURE_REVISION, dischargeInstrumentPressure } from "./instrument-pressure";
import { addValveLimitSwitches, VALVE_LIMIT_SWITCHES_REVISION } from "./valve-limit-switches";
import { flangeValveBrand, needsLineValveControls } from "./reon-valves";
import { usesTankInsertion } from "./tank-connection";
import { insertName } from "./component-insert-calculations";
export { selectDischargeInsertion };

export function dischargeFingerprint(project: ProjectConfig) {
  const e = project.entities, settings = e["station-settings"] as SettingsEntity;
  return JSON.stringify([FIRE_PUMP_INSTRUMENTS_REVISION,INSTRUMENT_CONNECTION_REVISION,PUMP_LINE_RULES_REVISION,VALVE_LIMIT_SWITCHES_REVISION,"discharge-tank-insertion-v2", usesTankInsertion(settings), settings.vibrationCompensators, flangeValveBrand(settings), settings.inletHead ?? null, e["station-dn"], e["system-input"], secondaryAllowed({ stationType: settings.stationType, jockey: settings.jockeyPump }) ? e["system-input-2"] : null, baseConfigurationIdentity((e["station-collectors"] as CollectorsEntity).discharge.configuration!)]);
}

export function dischargeHead(project: ProjectConfig, secondary = false): number | null {
  const settings = project.entities["station-settings"] as SettingsEntity;
  const input = project.entities[secondary ? "system-input-2" : "system-input"] as InputEntity;
  return input.calculated && typeof settings.inletHead === "number" && Number.isFinite(settings.inletHead) && typeof input.head === "number" && Number.isFinite(input.head)
    ? settings.inletHead + input.head : null;
}

export function commonDischargeHead(project: ProjectConfig): number | null {
  const collector = (project.entities["station-collectors"] as CollectorsEntity).discharge.configuration;
  const heads = [dischargeHead(project)];
  if (collector && secondaryAllowed(collector) && (project.entities["system-input-2"] as InputEntity).calculated) heads.push(dischargeHead(project, true));
  return heads.some(head => head === null) ? null : Math.max(...heads as number[]);
}

export function coreBuildDischargeSpec(project: ProjectConfig, database: { items: AssemblyComponent[] }, catalog: CollectorCatalog, valves: SpecItem[] = (project.entities["station-spec"] as { items: SpecItem[] }).items, pumps?:readonly Pump[]|null, automaticInsertions=false): SpecItem[] {
  database = { ...database, items: withLineFlangeHardware(database.items) };
  const e = project.entities, settings = e["station-settings"] as SettingsEntity, dn = e["station-dn"] as DnEntity;
  const collector = baseConfigurationIdentity((e["station-collectors"] as CollectorsEntity).discharge.configuration!);
  if (!collector || !(e["system-input"] as InputEntity).calculated) return [];
  const rows: SpecItem[] = [];
  const checkPressure = pressureChecksEnabled(settings);
  const instrumentPressure = dischargeInstrumentPressure(project, pumps);
  const fingerprint=JSON.stringify([DISCHARGE_INSTRUMENT_PRESSURE_REVISION,instrumentPressure,dischargeFingerprint(project)]);
  const parts = lineSpecParts(rows, "discharge", fingerprint, collector, database, catalog, dn.insertionDesigns, automaticInsertions, checkPressure);
  const { add, gasket, flax, flanges, fasteners } = parts;
  // Each wafer gets its OWN bolt stack. Integral flanges require two independent
  // joints and their actual flange thickness, not the wafer's face-to-face size.
  const valveJoints = (role: string, size: number, pn: number, count: number, item: AssemblyComponent | undefined, before: number | null, after: number | null, pumpSource?: string, butterfly = false, mounting?: Pick<JointStack,"pumpDrilling"|"pumpSeat"|"holes"|"pumpThickness">) => {
    const is017W = /\b017W\b/i.test(item?.family ?? "");
    const wafer = Boolean(item && /межфланц/i.test(item.family)) || is017W;
    const flanged = Boolean(item && !wafer && /фланц/i.test(item.family));
    if (!butterfly) gasket(`${role}-gaskets`, size, pn, 2 * count);
    if (!wafer && !flanged) {
      for (const [key, name] of [["bolts", "Болты"], ["nuts", "Гайки"], ["washers", "Шайбы"]]) {
        add(`${role}-fasteners-${key}`, `${name} для арматуры DN${size}`, count, `PN${pn} · исполнение арматуры не подтверждено; число стыков и длину крепежа уточнить`, undefined, "компл.");
      }
      return;
    }
    const reference = fastenerReference.find(row => row.dn === size && row.pn === pn);
    const check010 = /0?10[СC](?:\.Y)?/i.test(item!.family);
    const thickness = number(field(item!, /^(?:Строительная длина|Толщина межфланцевого элемента|L), мм$/i))
      ?? (is017W ? reference?.wafer017WLength ?? null : check010 ? reference?.wafer010CLength ?? null : null);
    const integral = equipmentFlangeThickness(item) ?? (/\b012F\b/i.test(item!.family) ? reference?.flange012FThickness ?? null : null);
    const source=`${reference?.checkValveSource??reference?.source??"Источник межфланцевого корпуса не подтверждён"}; учитываются фланцы с обеих сторон стыка.`;
    const inletSource = [source, pumpSource].filter(Boolean).join(" ");
    if(wafer) {
      const actual=waferFastenerLength(item,size,pn,thickness);
      fasteners(`${role}-fasteners`,size,pn,count,{gaskets:butterfly?0:2,thickness:actual.thickness,flangeThickness:flangeStack(before,after),fastener:check010?"stud":"bolt",allowStudFallback:true,...mounting,source:[inletSource,actual.source].filter(Boolean).join(" ")},role.endsWith("-valve"));
    }
    else {
      fasteners(`${role}-pump-fasteners`,size,pn,count,{gaskets:1,thickness:0,flangeThickness:flangeStack(before,integral),allowStudFallback:butterfly,...mounting,source:inletSource});
      fasteners(`${role}-fasteners`,size,pn,count,{gaskets:1,thickness:0,flangeThickness:flangeStack(after,integral),allowStudFallback:butterfly,source},role.endsWith("-valve"));
    }
  };
  const circuits = [false, ...(secondaryAllowed(collector) ? [true] : [])].filter(secondary => {
    const input = e[secondary ? "system-input-2" : "system-input"] as InputEntity;
    return input.calculated && (input.workingPumpCount ?? 0) + (input.reservePumpCount ?? 0) > 0;
  });
  for (const secondary of circuits) {
    const input = e[secondary ? "system-input-2" : "system-input"] as InputEntity;
    const selectedPump = pumps?.find(p => p.id === input.selectedPumpId);
    const h = dischargeHydraulics(dn,input,settings,secondary,selectedPump), prefix = secondary ? "secondary" : "primary", title = secondary ? "Контур 2" : "Контур 1";
    const count = (input.workingPumpCount ?? 0) + (input.reservePumpCount ?? 0), branch = secondary ? collector.secondary : collector.primary;
    const errors = [...h.errors];
    if (!branch || branch.dn !== h.dn || branch.connection !== h.connection || branch.pn !== h.pn) errors.push("Параметры отвода напорного коллектора не совпадают с арматурой. Исправьте переопределения в конструкторе коллекторов.");
    if (errors.length || !h.port) {
      add(`${prefix}-error`, `${title}: ошибка комплектации напорной линии`, 1, errors.join(" "), undefined, "компл.");
      continue;
    }
    const p = h.port, v = h.dn, pn = h.pn;
    const pumpSeat = p.connection === "flanged" ? pumpFlangeSeat(selectedPump, "outlet") : undefined;
    const pumpGrid = cdmPumpDrilling(selectedPump,"outlet",pumpSeat);
    let threads = addPumpConnectionAssembly({ parts, database, catalog, collector, port: p, pumpId: input.selectedPumpId, pumpSide: "outlet", pumpSeat, pumpGrid, valveDn: v, connection: h.connection, pn, count, prefix, title, vibration: Boolean(settings.vibrationCompensators), flangeValveBrand: flangeValveBrand(settings), terminal: "check" });
    const hasTank = usesTankInsertion(settings) && secondary === circuits.at(-1);
    const selected = (option: string) => database.items.find(item => item.id === valves.find(row => row.option === option)?.equipmentId);
    const outward = rows.find(row => row.insertionRequirement && row.assemblyRole?.startsWith(`${prefix}-`));
    const flanged = h.connection === "flanged";
    // The side takeoff fixes the tank spool's orientation. Provide a local disconnect
    // before the ball valve when the pump-side RF adapter has no union.
    const tankUnion = hasTank && !flanged && p.connection === "flanged";
    const checkValve = selected(`${prefix}CheckValve`), shutoffValve = selected(`${prefix}DischargeValve`);
    const groups = hasTank ? [{ quantity: count - 1, tank: false }, { quantity: 1, tank: true }] : [{ quantity: count, tank: false }];
    for (const { quantity, tank } of groups) {
      if (!quantity) continue;
      const firstRow = rows.length;
      const group = tank ? `${prefix}-tank` : prefix;
      if (flanged || tank) {
        const location = `${title} · обратный клапан → вставка → ${flanged ? "затвор" : "шаровой кран"}`;
        const fallback = !tank && flanged ? selectDischargeInsertion(database.items, v, pn, collector.material).item : undefined;
        const between = parts.insertion(`${group}-between-valves-insertion`, tank ? insertName("straight", v, v, collector.material, h.connection, h.connection, true) : `Вставка ФФ DN${v}–${v}`,
          quantity, `${location} · PN${pn} · ${collector.material === "aisi304" ? "AISI 304" : "Ст20"}`,
          {fromDn:v, toDn:v, fromConnection:h.connection, toConnection:h.connection, pn, purpose:"between-valves", tankConnection:tank}, fallback);
        if (flanged) {
          flanges(`${group}-between-valves-flanges`, v, pn, 2 * quantity, between);
          const generic = valveFlangeGrip(jointFlangeThickness(database,collector.material,v,pn).thicknessMm,jointFlangeThickness(database,collector.material,v,pn,undefined,undefined,undefined,true).thicknessMm);
          const end = (row:SpecItem|undefined,side:"from"|"to") => row?.insertionAssembly ? valveFlangeGrip(parts.insertionEndThickness(row,side),parts.insertionEndThickness(row,side,true)) : row && generic !== null ? generic / 2 : null;
          const pump = !settings.vibrationCompensators && p.connection === "flanged" && p.dn === v ? pumpSeat ?? parts.pumpFlangeReference(v, pn) : undefined;
          valveJoints(`${group}-check`, v, pn, quantity, checkValve, pump ? pump.thickness : end(outward,"to"), end(between,"from"), pump?.source, false,
            pump && {pumpDrilling:pumpGrid,pumpSeat:pumpSeat?.pumpSeat,holes:pumpSeat?.holes,pumpThickness:pump.thickness});
          valveJoints(`${group}-valve`, v, pn, quantity, shutoffValve, end(between,"to"), parts.collectorSideThickness(v,pn,generic), undefined, h.valveType === "butterfly");
        } else if (tank && tankUnion) {
          const union = selectThreadedUnion(database.items, v, pn);
          add(`${group}-valve-union`, union?.family ?? `Сгон разъёмный ВР/НР DN${v}`, quantity,
            `${title} · ВР к вставке со сгоном бака, НР к шаровому крану · PN${pn}`, union);
        }
      } else {
        const nipple = selectStraightThreadedNipple(database.items, v, pn);
        add(`${prefix}-between-valves-nipple`, `Ниппель латунный НР/НР DN${v}`, quantity, `${title} · обратный клапан → шаровой кран · PN${pn}`, nipple);
      }
      if (hasTank) for (const row of rows.slice(firstRow)) row.pumpPlacement = tank ? "last" : "except-last";
    }
    if (!flanged) threads += 2;
    if (flanged && h.valveType === "butterfly" && needsLineValveControls(settings, secondary)) {
      addValveLimitSwitches(parts, database.items, prefix, count, v, shutoffValve, flangeValveBrand(settings));
    }
    if (threads) flax(`${prefix}-flax`, (count * threads + Number(tankUnion)) * .1,
      `${title} · ${count} нас. × ${threads} резьбовых соединений${tankUnion ? " + 1 стык американки у вставки бака" : ""} × 0,1 м`);
  }
  addFirePumpInstruments(parts, database.items, project, pumps);
  if (collector.dn) {
    if (collector.connection === "flanged") {
      gasket("network-gaskets", collector.dn, collector.pn, settings.collectorPlugs ? 1 : 2);
      fasteners("network-fasteners", collector.dn, collector.pn, settings.collectorPlugs ? 1 : 2, false, true);
    } else flax("network-flax", settings.collectorPlugs ? .1 : .2, "Два подключения коллектора к сети × 0,1 м, независимо от числа насосов");
  }
  const instruments = settings.stationType === "fire" || settings.stationType === "combined" ? 2 : 1;
  const gaugeHead = checkPressure ? commonDischargeHead(project) : instrumentPressure.headM;
  for (const instrument of selectDischargeInstruments(database.items, gaugeHead, checkPressure ? undefined : instrumentPressure, checkPressure).filter(item => item.role === "gauge")) {
    add(instrument.role, instrument.name, instruments, instrument.details, instrument.item, "шт.", undefined, instrument.description, instrument.warning ? "confirmation" : undefined);
  }
  const instrumentValve = database.items.find(item => item.catalogId === "шаровые-краны" && field(item, /^Артикул$/i) === "44.15.В-В.С.Б" && itemDn(item) === 15 && (number(field(item, /^PN$/i)) ?? 0) >= collector.pn);
  add("instrument-valve", instrumentValve ? `${itemName(instrumentValve)} · DN15` : "Кран LD Pride 44.15.В-В.С.Б DN15", instruments, "DN15 · PN40 · арматура КИП напорной линии", instrumentValve);
  flax("instrument-seals", instruments * .2, "Коллектор → общий кран → манометр G1/2 напрямую: 2 стыка × 0,1 м; боковые переходники и их уплотнения учтены в комплекте преобразователя");
  return rows;
}

export function replaceDischargeSpec(items: SpecItem[], generated: SpecItem[]): SpecItem[] {
  const legacyVibration = (item: SpecItem) => item.assemblyRole === "template-vibration";
  return [...items.filter(item => item.generatedBy !== "discharge-line" && !legacyVibration(item)), ...generated];
}

const checkDischargePressure = (head: number | null, name: string, limit?: number | null, label?: string): InletPressureCheck => {
  const check = checkInletPressure(head, name, limit, label);
  return { ...check, message: check.message.replaceAll("на входе", "на выходе (напор на входе + напор насоса)") };
};
export function checkDischargeSpecPressure(project: ProjectConfig, items: SpecItem[], database?: { items: AssemblyComponent[] }, catalog?: CollectorCatalog, pumps?: readonly Pump[] | null): SpecItem[] {
  if (!pressureChecksEnabled(project.entities["station-settings"] as SettingsEntity)) return items.map(item=>acceptInstrumentFitting(withoutPressureChecks(item)));
  const e = project.entities, dn = e["station-dn"] as DnEntity, collector = baseConfigurationIdentity((e["station-collectors"] as CollectorsEntity).discharge.configuration!);
  const components = new Map([...suctionCatalogItems, ...(database?.items ?? [])].map(item => [item.id, item]));
  const common = commonDischargeHead(project);
  return items.map(item => {
    if(isAcceptedInstrumentFitting(item))return acceptInstrumentFitting(item);
    // These instruments use the accepted automatic KIP selection policy.
    // Do not reintroduce generic missing-passport confirmations afterwards.
    if(item.option==="pressureTransducer"||item.hydraulicPart?.option==="pressureTransducer"||item.generatedBy==="discharge-line"&&/^(?:primary|secondary)-sensor-/.test(item.assemblyRole??""))return withoutPressureChecks(item);
    let checks: InletPressureCheck[];
    if (item.option === "dischargeCollector" && collector) {
      checks = [checkDischargePressure(common, "Напорный коллектор", collector.pn, `PN${collector.pn}`)];
      if (catalog) for (const row of calculateCollector(collector, catalog).bom) {
        if (row.kind !== "welding" && row.kind !== "painting") checks.push(checkDischargePressure(common, row.name, catalog.components.find(part => part.id === row.componentId)?.pn));
      }
    } else if (item.section === "pump") {
      const secondary = item.option === "secondaryPump";
      if (secondary && (!collector || !secondaryAllowed(collector))) return item;
      const input = e[secondary ? "system-input-2" : "system-input"] as InputEntity;
      const port = resolvePumpPortData(dn, { ...input, selectedPumpId: item.equipmentId ?? input.selectedPumpId }, secondary, "outlet", pumps?.find(p=>p.id===(item.equipmentId??input.selectedPumpId)));
      checks = [checkDischargePressure(dischargeHead(project, secondary), `${item.name}: допустимое давление на выходе`, port?.maxPressure)];
    } else {
      if (item.section !== "discharge" || /(?:fasteners|limit-switches|error)/.test(item.assemblyRole ?? "") || (!item.generatedBy && !/^(?:primary|secondary)(?:Check|Discharge)Valve$/.test(item.option ?? ""))) return item;
      const role = item.assemblyRole ?? item.option ?? "";
      const head = role.startsWith("primary") ? dischargeHead(project) : role.startsWith("secondary") ? dischargeHead(project, true) : common;
      const componentRating = componentPressureLimit(components.get(item.equipmentId ?? ""));
      const rating = item.selectedPn && item.selectedPn > 0
        ? { bar: Math.min(item.selectedPn, componentRating?.bar ?? Infinity), label: `PN${item.selectedPn}` } : componentRating;
      const part = catalog?.components.find(part => part.id === item.equipmentId);
      checks = [checkDischargePressure(head, item.name, rating?.bar ?? part?.pn, rating?.label)];
    }
    const baseStatus = item.dischargePressureCheck?.baseStatus ?? item.inletPressureCheck?.baseStatus ?? item.status;
    const warning = [...checks, ...(item.inletPressureCheck?.checks ?? [])].some(pressureCheckWarning);
    return { ...item, status: warning && baseStatus !== "clarify" ? "confirmation" : baseStatus, dischargePressureCheck: { baseStatus, checks } };
  });
}

export function buildDischargeSpec(...args: Parameters<typeof coreBuildDischargeSpec>): ReturnType<typeof coreBuildDischargeSpec> {
  return engineeringOperation("buildDischargeSpec", coreBuildDischargeSpec, args);
}

registerOperation("buildDischargeSpec", ["project","database","catalog","valves","pumps"], coreBuildDischargeSpec);
