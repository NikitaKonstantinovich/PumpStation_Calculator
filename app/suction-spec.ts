import { engineeringOperation, registerOperation } from "./engineering/runtime";
import { baseConfigurationIdentity } from "./base-values";
import type { DnEntity, InputEntity, ProjectConfig, SettingsEntity, SpecItem } from "./project-config";
import type { CollectorsEntity } from "./collector-project";
import { collectorPressureChecks, secondaryAllowed, type CollectorCatalog } from "./collector-calculations";
import { checkInletPressure, suctionHydraulics } from "./dn-defaults";
import { resolvePumpPortData } from "./pump-ports";
import { componentPressureLimit, withInletPressureChecks } from "./suction-pressure";
import { suctionCatalogItems, withLineFlangeHardware, type AssemblyComponent } from "./suction-catalog";
import { selectSuctionInstruments } from "./suction-instruments";
import { lineSpecParts, field, number, itemDn, itemName } from "./line-spec-parts";
import { addPumpConnectionAssembly } from "./line-vibration";
import { cdmPumpDrilling, pumpFlangeSeat } from "./pump-flange-seat";
import { PUMP_LINE_RULES_REVISION } from "./line-insertion";
import { pressureChecksEnabled, withoutPressureChecks } from "./pressure-check-policy";
import { flangeStack, equipmentFlangeThickness } from "./line-joint-stack";
import { jointFlangeThickness } from "./joint-flange-dimensions";
import { waferFastenerLength, valveFlangeGrip } from "./wafer-fastener-length";
import fastenerReference from "./suction-fasteners.json";
import { INSTRUMENT_CONNECTION_REVISION, addInstrumentSideConnection, isAcceptedInstrumentFitting, acceptInstrumentFitting } from "./instrument-connection";
import { addValveLimitSwitches, VALVE_LIMIT_SWITCHES_REVISION } from "./valve-limit-switches";
import { flangeValveBrand, needsLineValveControls } from "./reon-valves";
import type { Pump } from "./pump-catalog";
import { INSTRUMENT_PRESSURE_REVISION } from "./instrument-pressure";

export function suctionFingerprint(project:ProjectConfig) {
  const e=project.entities, settings=e["station-settings"] as SettingsEntity;
  return JSON.stringify([INSTRUMENT_CONNECTION_REVISION,PUMP_LINE_RULES_REVISION,VALVE_LIMIT_SWITCHES_REVISION,"instruments-v2","seals-v2","instrument-valve-v1",settings.vibrationCompensators, flangeValveBrand(settings),settings.inletHead??null,e["station-dn"],e["system-input"],secondaryAllowed({stationType:settings.stationType,jockey:settings.jockeyPump})?e["system-input-2"]:null,settings.stationType,settings.jockeyPump,baseConfigurationIdentity((e["station-collectors"] as CollectorsEntity).suction.configuration!)]);
}

export function coreBuildSuctionSpec(project:ProjectConfig, database:{items:AssemblyComponent[]}, catalog:CollectorCatalog, valves:SpecItem[]=(project.entities["station-spec"] as {items:SpecItem[]}).items, pumps?:readonly Pump[]|null, automaticInsertions=false):SpecItem[] {
  database = { ...database, items: withLineFlangeHardware(database.items) };
  const e=project.entities, settings=e["station-settings"] as SettingsEntity, dn=e["station-dn"] as DnEntity;
  const collector=baseConfigurationIdentity((e["station-collectors"] as CollectorsEntity).suction.configuration!);
  if (!collector || !(e["system-input"] as InputEntity).calculated) return [];
  const rows:SpecItem[]=[], fingerprint=JSON.stringify([INSTRUMENT_PRESSURE_REVISION,suctionFingerprint(project)]);
  const parts = lineSpecParts(rows, "suction", fingerprint, collector, database, catalog, dn.insertionDesigns, automaticInsertions, pressureChecksEnabled(settings));
  const { add, gasket, flax, fasteners } = parts;
  const circuits=[false,...(secondaryAllowed(collector)?[true]:[])];
  for(const secondary of circuits) {
    const input=e[secondary?"system-input-2":"system-input"] as InputEntity;
    if(!input.calculated) continue;
    const selectedPump = pumps?.find(p => p.id === input.selectedPumpId);
    const h=suctionHydraulics(dn,input,settings,secondary,selectedPump), prefix=secondary?"secondary":"primary", title=secondary?"Контур 2":"Контур 1", count=(input.workingPumpCount??0)+(input.reservePumpCount??0), branch=secondary?collector.secondary:collector.primary;
    const errors=[...h.errors];
    if(branch && (branch.dn!==h.dn || branch.connection!==h.connection || branch.pn!==h.pn)) errors.push("Параметры отвода коллектора не совпадают с арматурой. Исправьте переопределения в конструкторе коллекторов.");
    if(errors.length || !h.port) {add(`${prefix}-error`,`${title}: ошибка комплектации всасывающей линии`,1,errors.join(" "),undefined,"компл.");continue;}
    const p=h.port, v=h.dn, pn=h.pn;
    const pumpSeat = p.connection === "flanged" ? pumpFlangeSeat(selectedPump, "inlet") : undefined;
    const pumpGrid = cdmPumpDrilling(selectedPump,"inlet",pumpSeat);
    const threads = addPumpConnectionAssembly({ parts, database, catalog, collector, port: p, pumpId: input.selectedPumpId, pumpSide: "inlet", pumpSeat, pumpGrid, valveDn: v, connection: h.connection, pn, count, prefix, title, vibration: Boolean(settings.vibrationCompensators), flangeValveBrand: flangeValveBrand(settings), terminal: "valve" });
    if(h.connection==="flanged") {
      if(h.valveType!=="butterfly") gasket(`${prefix}-valve-gaskets`,v,pn,2*count);
      const outward=rows.find(row=>row.insertionRequirement&&row.assemblyRole?.startsWith(`${prefix}-`));
      const generic=valveFlangeGrip(jointFlangeThickness(database,collector.material,v,pn).thicknessMm,jointFlangeThickness(database,collector.material,v,pn,undefined,undefined,undefined,true).thicknessMm);
      const pump = !settings.vibrationCompensators && p.connection === "flanged" && p.dn === v
        ? pumpSeat ?? parts.pumpFlangeReference(v, pn) : undefined;
      const before=pump ? pump.thickness : outward?.insertionAssembly?valveFlangeGrip(parts.insertionEndThickness(outward,"to"),parts.insertionEndThickness(outward,"to",true)):outward&&generic!==null?generic/2:null;
      const after=parts.collectorSideThickness(v,pn,generic);
      const mounting = pump ? {pumpSeat:pumpSeat?.pumpSeat,holes:pumpSeat?.holes,pumpDrilling:pumpGrid,pumpThickness:pump.thickness} : {};
      const valve=database.items.find(item=>item.id===valves.find(row=>row.option===`${prefix}SuctionValve`)?.equipmentId);
      const source="Стык всасывающей арматуры. Учитываются корпус выбранной арматуры и толщины обоих соседних фланцев.";
      if(h.valveType==="butterfly"){
        const reference=fastenerReference.find(row=>row.dn===v&&row.pn===pn);
        const is017W=/\b017W\b/i.test(valve?.family??"");
        const thickness=valve?number(field(valve,/^(?:Строительная длина|Толщина межфланцевого элемента|L), мм$/i))??(is017W?reference?.wafer017WLength??null:null):null;
        const actual=waferFastenerLength(valve,v,pn,thickness);
        fasteners(`${prefix}-valve-fasteners`,v,pn,count,{gaskets:0,thickness:actual.thickness,flangeThickness:flangeStack(before,after),allowStudFallback:true,...mounting,source:[source,pump?.source,reference?.source,actual.source].filter(Boolean).join(" ")},true);
      }else{
        const integral=equipmentFlangeThickness(valve);
        fasteners(`${prefix}-valve-inlet-fasteners`,v,pn,count,{gaskets:1,thickness:0,flangeThickness:flangeStack(before,integral),...mounting,source:[source,pump?.source].filter(Boolean).join(" ")});
        fasteners(`${prefix}-valve-fasteners`,v,pn,count,{gaskets:1,thickness:0,flangeThickness:flangeStack(after,integral),source},true);
      }
      if (h.valveType === "butterfly" && needsLineValveControls(settings, secondary)) {
        addValveLimitSwitches(parts, database.items, prefix, count, v, valve, flangeValveBrand(settings));
      }
    }
    if(threads) flax(`${prefix}-flax`,count*threads*.1,`${title} · ${count} нас. × ${threads} резьбовых соединения × 0,1 м`);
  }
  if(collector.dn) {
    if(collector.connection==="flanged") {gasket("network-gaskets",collector.dn,collector.pn,settings.collectorPlugs?1:2);fasteners("network-fasteners",collector.dn,collector.pn,settings.collectorPlugs?1:2,false,true);}
    else flax("network-flax",settings.collectorPlugs ? .1 : .2,"Два подключения коллектора к сети × 0,1 м, независимо от числа насосов");
  }
  const instruments=settings.stationType==="fire"||settings.stationType==="combined"?2:1;
  for (const instrument of selectSuctionInstruments(database.items)) {
    add(instrument.role,instrument.name,instruments,instrument.details,instrument.item,"шт.",undefined,instrument.description,instrument.warning?"confirmation":undefined);
  }
  const instrumentValve=database.items.find(x=>x.catalogId==="шаровые-краны"&&field(x,/^Артикул$/i)==="44.15.В-В.С.Б"&&itemDn(x)===15&&(number(field(x,/^PN$/i))??0)>=collector.pn);
  add("instrument-valve",instrumentValve?`${itemName(instrumentValve)} · DN15`:"Кран LD Pride 44.15.В-В.С.Б DN15",instruments,"DN15 · PN40 · арматура КИП · дренаж и воздухоотводчик",instrumentValve,"шт.",undefined,instrumentValve?"Модель и цена заданы пользователем: 650 ₽/шт.":"Указанная модель DN15 PN40 отсутствует в базе или не подходит по PN коллектора — требуется уточнение");
  addInstrumentSideConnection(parts, database.items, instruments, "реле");
  flax("instrument-seals", instruments * .5, "Коллектор → общий кран → манометр G1/2 напрямую; боковой порт → переходник → футорка → реле G1/4: 5 соединений × 0,1 м на комплект КИП");
  return rows;
}

export function replaceSuctionSpec(items:SpecItem[],generated:SpecItem[]):SpecItem[] {
  return [...items.filter(item=>item.generatedBy!=="suction-line"&&item.assemblyRole!=="template-suction-instrument"),...generated];
}

export function checkSuctionSpecPressure(project: ProjectConfig, items: SpecItem[], database?: { items: AssemblyComponent[] }, catalog?: CollectorCatalog, pumps?: readonly Pump[] | null): SpecItem[] {
  const settings = project.entities["station-settings"] as SettingsEntity;
  if (!pressureChecksEnabled(settings)) return items.map(item=>acceptInstrumentFitting(withoutPressureChecks(item)));
  const dn = project.entities["station-dn"] as DnEntity;
  const collector = (project.entities["station-collectors"] as CollectorsEntity).suction.configuration;
  const components = new Map([...suctionCatalogItems, ...(database?.items ?? [])].map(item => [item.id, item]));
  return items.map(item => {
    if(isAcceptedInstrumentFitting(item))return acceptInstrumentFitting(item);
    if (item.option === "suctionCollector" && collector) return withInletPressureChecks(item, collectorPressureChecks(collector, settings.inletHead, catalog));
    if (item.section === "pump") {
      const secondary = item.option === "secondaryPump";
      if (secondary && (!collector || !secondaryAllowed(collector))) return item;
      const input = project.entities[secondary ? "system-input-2" : "system-input"] as InputEntity;
      const port = resolvePumpPortData(dn, { ...input, selectedPumpId: item.equipmentId ?? input.selectedPumpId }, secondary, "inlet", pumps?.find(p=>p.id===(item.equipmentId??input.selectedPumpId)));
      return withInletPressureChecks(item, [checkInletPressure(settings.inletHead, `${item.name}: допустимое давление на входе`, port?.maxInletPressure)]);
    }
    // Fasteners and limit switches have no independent hydraulic pressure rating.
    if (item.section !== "suction" || /(?:fasteners|limit-switches|error)/.test(item.assemblyRole ?? "")) return item;
    const component = components.get(item.equipmentId ?? "");
    const componentRating = componentPressureLimit(component);
    const rating = item.selectedPn && item.selectedPn > 0
      ? { bar: Math.min(item.selectedPn, componentRating?.bar ?? Infinity), label: `PN${item.selectedPn}` } : componentRating;
    const catalogPart = catalog?.components.find(part => part.id === item.equipmentId);
    const limit = rating ?? (catalogPart?.pn ? { bar: catalogPart.pn, label: `PN${catalogPart.pn}` } : null);
    return withInletPressureChecks(item, [checkInletPressure(settings.inletHead, item.name, limit?.bar, limit?.label)]);
  });
}

export function buildSuctionSpec(...args: Parameters<typeof coreBuildSuctionSpec>): ReturnType<typeof coreBuildSuctionSpec> {
  return engineeringOperation("buildSuctionSpec", coreBuildSuctionSpec, args);
}

registerOperation("buildSuctionSpec", ["project","database","catalog","valves","pumps"], coreBuildSuctionSpec);
