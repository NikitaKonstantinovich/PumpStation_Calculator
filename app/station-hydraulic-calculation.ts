import { engineeringOperation, registerOperation } from "./engineering/runtime";
import type {CollectorMaterial,DnEntity,InputEntity,SettingsEntity,ValveConnection,ValvePn,ShutoffValveType,SpecOption,SpecItem,SpecSection,SpecEntity,ProjectConfig} from "./project-config";
import type {Pump} from "./pump-catalog";
import {componentFieldLabel,type ComponentItem,type ComponentPrice,type ComponentsDatabase} from "./component-database-types";
import {isCalculated} from "./calculated-input";
import {recommendedDn,defaultCollectorMaterial,resolveDnConnection,suctionHydraulics,dischargeHydraulics} from "./dn-defaults";
import {buildSuctionSpec,coreBuildSuctionSpec,replaceSuctionSpec,checkSuctionSpecPressure} from "./suction-spec";
import {buildDischargeSpec,coreBuildDischargeSpec,replaceDischargeSpec,checkDischargeSpecPressure} from "./discharge-spec";
import {normalizeSpecificationItems,specificationOption} from "./specification-items";
import type {CollectorsEntity} from "./collector-project";
import {bindProjectComponents} from "./base-values-components";
import { velocityRulesFor } from "./base-values";
import { flangeValveBrand, isDendorValve, reonValveColor, reonValveFamily, reonValveId, type FlangeValveBrand } from "./reon-valves";
const isSecondaryEnabled = (settings: SettingsEntity) => settings.stationType === "combined" || (settings.stationType === "fire" && settings.jockeyPump);

type DnField="suctionCollectorDn"|"dischargeCollectorDn"|"suctionValveDn"|"dischargeValveDn"|"secondarySuctionCollectorDn"|"secondaryDischargeCollectorDn"|"secondarySuctionValveDn"|"secondaryDischargeValveDn";
type CircuitId="primary"|"secondary";
type CircuitDnConfig={
  suction:ReturnType<typeof suctionHydraulics>;
  discharge:ReturnType<typeof dischargeHydraulics>;
  id:CircuitId;title:string;stationFlow:number;pumpFlow:number;workingPumpCount:number;totalPumpCount:number;
  values:Record<DnField,number>;connection:ValveConnection;pn:ValvePn;suctionValveType:ShutoffValveType;dischargeValveType:ShutoffValveType;
  connectionField:"connectionType"|"secondaryConnectionType";pnField:"pn"|"secondaryPn";suctionTypeField:"suctionValveType"|"secondarySuctionValveType";dischargeTypeField:"dischargeValveType"|"secondaryDischargeValveType";
  rows:Array<{field:DnField;title:string;subtitle:string;flow:number}>;
  threadedAllowed:boolean;forcedFlanged:boolean;color:"red"|"blue";
  flangeValveBrand: FlangeValveBrand;
};
const isJockeyCircuit=(settings:SettingsEntity,secondary:boolean)=>secondary&&settings.stationType==="fire"&&settings.jockeyPump;

export const coreGetCircuitDnConfig=(entity:DnEntity,input:InputEntity,settings:SettingsEntity,secondary=false,pump?:Pump):CircuitDnConfig|null=>{
  if(!isCalculated(input))return null;
  const stationFlow = input.flowRate, pumpFlow = stationFlow / Math.max(1, input.workingPumpCount);
  const base = settings.baseValues?.values;
  const collectorDn = recommendedDn(stationFlow, velocityRulesFor(base, "collectors"));
  const pumpDn = recommendedDn(pumpFlow, velocityRulesFor(base, "valves"));
  const values:Record<DnField,number>={
    suctionCollectorDn:entity.suctionCollectorDn??collectorDn,dischargeCollectorDn:entity.dischargeCollectorDn??collectorDn,suctionValveDn:entity.suctionValveDn??pumpDn,dischargeValveDn:entity.dischargeValveDn??pumpDn,
    secondarySuctionCollectorDn:entity.secondarySuctionCollectorDn??collectorDn,secondaryDischargeCollectorDn:entity.secondaryDischargeCollectorDn??collectorDn,secondarySuctionValveDn:entity.secondarySuctionValveDn??pumpDn,secondaryDischargeValveDn:entity.secondaryDischargeValveDn??pumpDn,
  };
  const suction=suctionHydraulics(entity,input,settings,secondary,pump);
  const discharge=dischargeHydraulics(entity,input,settings,secondary,pump);
  values[secondary?"secondarySuctionValveDn":"suctionValveDn"]=suction.dn;
  values[secondary?"secondaryDischargeValveDn":"dischargeValveDn"]=discharge.dn;
  const valveDns=secondary?[values.secondarySuctionValveDn,values.secondaryDischargeValveDn]:[values.suctionValveDn,values.dischargeValveDn],maxValveDn=Math.max(...valveDns);
  const jockey=isJockeyCircuit(settings,secondary);
  const savedConnection=secondary?entity.secondaryConnectionType:entity.connectionType;
  const {connection,forcedFlanged,threadedAllowed}=resolveDnConnection(settings,maxValveDn,secondary,savedConnection);
  const suctionValveType:ShutoffValveType=suction.valveType,dischargeValveType:ShutoffValveType=discharge.valveType;
  const fields=secondary?{suctionCollector:"secondarySuctionCollectorDn" as const,dischargeCollector:"secondaryDischargeCollectorDn" as const,suctionValve:"secondarySuctionValveDn" as const,dischargeValve:"secondaryDischargeValveDn" as const}:{suctionCollector:"suctionCollectorDn" as const,dischargeCollector:"dischargeCollectorDn" as const,suctionValve:"suctionValveDn" as const,dischargeValve:"dischargeValveDn" as const};
  const brand = flangeValveBrand(settings);
  return {suction,discharge,id:secondary?"secondary":"primary",title:secondary?(jockey?"Контур 2 · жокей-насос":"Контур 2 · совмещённая НС"):"Основной контур",stationFlow,pumpFlow,workingPumpCount:input.workingPumpCount,totalPumpCount:input.workingPumpCount+input.reservePumpCount,values,connection,pn:(secondary?entity.secondaryPn:entity.pn)??16,suctionValveType,dischargeValveType,connectionField:secondary?"secondaryConnectionType":"connectionType",pnField:secondary?"secondaryPn":"pn",suctionTypeField:secondary?"secondarySuctionValveType":"suctionValveType",dischargeTypeField:secondary?"secondaryDischargeValveType":"dischargeValveType",threadedAllowed,forcedFlanged,flangeValveBrand:brand,
    color:brand==="reon"?reonValveColor(settings):settings.stationType==="fire"||settings.stationType==="combined"&&!secondary?"red":"blue",rows:[
    {field:fields.suctionCollector,title:"Всасывающий коллектор",subtitle:"Расход контура",flow:stationFlow},{field:fields.dischargeCollector,title:"Напорный коллектор",subtitle:"Расход контура",flow:stationFlow},{field:fields.suctionValve,title:"Арматура на всасе насоса",subtitle:"Расход одного рабочего насоса",flow:pumpFlow},{field:fields.dischargeValve,title:"Арматура на напоре насоса",subtitle:"Расход одного рабочего насоса",flow:pumpFlow},
  ]};
};

const componentDn=(item:ComponentItem)=>{for(const field of item.fields){const label=componentFieldLabel(field),match=String(field.value??"").match(/(?:DN|Ду)\s*(\d+)/i);if(/^DN$|условн|диаметр/i.test(label)&&match)return Number(match[1]);}return null;};
const componentText=(item:ComponentItem)=>`${item.family} ${item.fields.flatMap(field=>[...field.headerPath,String(field.value??"")]).join(" ")}`;
const componentPns=(item:ComponentItem)=>[...componentText(item).matchAll(/PN\s*(10|16|25)(?:\s*\/\s*(10|16|25))?/gi)].flatMap(match=>[Number(match[1]),match[2]?Number(match[2]):null]).filter((value):value is number=>value!==null);
const componentRatedPn=(item:ComponentItem)=>{
  const raw=String(item.fields.find(field=>/^PN$/i.test(componentFieldLabel(field)))?.value??"");
  const values=[...raw.matchAll(/\b(?:PN\s*)?(\d+(?:[.,]\d+)?)\b/gi)].map(match=>Number(match[1].replace(",",".")));
  return values.length ? Math.max(...values) : undefined;
};
// The existing binding catalogue table is the LD Pride 47 female/female lever series.
// Keep its source IDs and prices; the legacy family names omit the manufacturer.
const isLdPride47Ball=(item:ComponentItem,dn:number)=>{
  const article=item.fields.find(field=>componentFieldLabel(field)==="Артикул")?.value;
  return article ? new RegExp(`^(?:LD Pride\\s+)?47\\.${dn}\\.[ВB]-[ВB]\\.[РP]$`,"i").test(String(article).trim())
    : /^шаровые-краны-001-r019[3-8]$/.test(item.id)&&/латун/i.test(item.family)&&/ручка[\s—–-]*рычаг/i.test(item.family);
};
const isBrassCoreCheck=(item:ComponentItem)=>/латунн[а-яё]*\s+сердечник/i.test(item.family)&&!/фланц/i.test(item.family);
const checkValvePns=(item:ComponentItem):number[]=>{
  const rated=componentRatedPn(item);
  if(rated!==undefined&&isBrassCoreCheck(item))return [rated];
  const explicit=componentPns(item);if(explicit.length)return explicit;
  const text=componentText(item);
  // Original price table: AquaHit CV.720, nominal PN10 in the passport.
  if(/^обратные-клапаны-004-r018[3-8]$/.test(item.id))return [10];
  if(/010C\.Y.*красн/i.test(text))return [16];
  if(/\b(?:010C(?:\.Y)?|012F(?:\.[ZM])?)\b/i.test(text))return [10,16];
  return [];
};
const checkValveMaterial=(material:CollectorMaterial,connection:ValveConnection)=>connection==="threaded"?"Латунь":material==="aisi304"?"Нержавеющая сталь":"Чугун";
const componentColor=(item:ComponentItem):"red"|"blue"|"neutral"=>/красн/i.test(componentText(item))?"red":/син/i.test(componentText(item))?"blue":"neutral";
type ValveSelectionKind="butterfly"|"ball"|"check";
type ValveSelection={item:ComponentItem;price:ComponentPrice|null;execution:string;material:string|null;rating?:number};
export const coreSelectValveComponent=(items:ComponentItem[],kind:ValveSelectionKind,dn:number,connection:ValveConnection,pn:ValvePn,color:"red"|"blue",collectorMaterial:CollectorMaterial):ValveSelection|null=>{
  const catalogId=kind==="butterfly"?"затворы":kind==="ball"?"шаровые-краны":"обратные-клапаны";
  return rankValve(valvesByDn(items,catalogId,dn),kind,dn,connection,pn,color,collectorMaterial);
};
export function coreValvesByDn(items:ComponentItem[],category:string,dn:number){return items.filter(item=>item.catalogId===category&&componentDn(item)===dn);}
export const coreRankValve=(candidates:ComponentItem[],kind:ValveSelectionKind,dn:number,connection:ValveConnection,pn:ValvePn,color:"red"|"blue",collectorMaterial:CollectorMaterial):ValveSelection|null=>{
  if(kind==="ball"){
    if(connection!=="threaded")return null;
    const seriesRating=dn<=25?40:25;
    const ranked=candidates.filter(item=>isLdPride47Ball(item,dn))
      .flatMap(item=>{
        const declared=componentPns(item);
        const rating=Math.min(seriesRating,componentRatedPn(item)??(declared.length?Math.max(...declared):seriesRating));
        const price=item.prices.find(price=>price.currency==="RUB"&&Number.isFinite(price.amount)&&price.amount>0);
        return rating>=pn&&price?[{item,price,rating}]:[];
      })
      .sort((a,b)=>a.price.amount-b.price.amount||a.item.id.localeCompare(b.item.id));
    const best=ranked[0];
    return best?{...best,execution:"резьбовое · ручка-рычаг",material:"Латунь"}:null;
  }
  if(connection==="threaded"){
    if(kind!=="check")return null;
    const best=candidates.filter(isBrassCoreCheck).flatMap(item=>{
      const rating=Math.max(...checkValvePns(item));
      const price=item.prices.find(entry=>entry.currency==="RUB"&&/латун/i.test(entry.label)&&Number.isFinite(entry.amount)&&entry.amount>0);
      return rating>=pn&&price?[{item,price,rating}]:[];
    }).sort((a,b)=>a.rating-b.rating||a.price.amount-b.price.amount||a.item.id.localeCompare(b.item.id))[0];
    return best?{...best,execution:"резьбовое ВР/ВР",material:"Латунь"}:null;
  }
  candidates=candidates.filter(item=>!item.id.startsWith("reon:")&&(kind==="butterfly"||kind==="check"&&/фланц/i.test(componentText(item))));
  candidates=candidates.filter(item=>{const pns=kind==="check"?checkValvePns(item):componentPns(item);return !pns.length||pns.includes(pn);});
  const actuation=kind==="butterfly"?(dn<=150?/рукоятк/i:/редуктор/i):null;
  const material=kind==="check"?checkValveMaterial(collectorMaterial,connection):null;
  const ranked=candidates.map(item=>{const price=actuation?item.prices.find(entry=>actuation.test(entry.label))??null:material?item.prices.find(entry=>entry.label.toLocaleLowerCase("ru-RU").includes(material.toLocaleLowerCase("ru-RU")))??null:item.prices[0]??null,colorRank=color==="red"?(componentColor(item)==="red"?0:1):(componentColor(item)==="blue"?0:componentColor(item)==="neutral"?1:2),pnRank=(kind==="check"?checkValvePns(item):componentPns(item)).includes(pn)?0:1;return {item,price,colorRank,pnRank};}).filter(candidate=>(kind!=="butterfly"&&kind!=="check")||candidate.price).sort((a,b)=>a.colorRank-b.colorRank||a.pnRank-b.pnRank||(a.price?.amount??Number.MAX_VALUE)-(b.price?.amount??Number.MAX_VALUE));
  const best=ranked[0];if(!best)return null;
  return {item:best.item,price:best.price,execution:kind==="butterfly"?(dn<=150?"с рукояткой":"с редуктором"):"фланцевое",material};
};

function valveForCircuit(items: ComponentItem[], kind: ValveSelectionKind, dn: number, connection: ValveConnection, circuit: CircuitDnConfig, material: CollectorMaterial): ValveSelection | null {
  const { pn, color } = circuit;
  if (connection !== "flanged" || kind === "ball") {
    return selectValveComponent(items, kind, dn, connection, pn, color, material);
  }
  if (circuit.flangeValveBrand === "dendor") {
    return selectValveComponent(items.filter(isDendorValve), kind, dn, connection, pn, color, material);
  }
  const id=reonValveId(kind,color,dn);
  const item=pn===16?items.find(candidate=>candidate.id===id):undefined;
  if(!item)return null;
  return {item, price:item.prices[0]??null, execution:kind==="butterfly"?"с рукояткой":"межфланцевое",
    material:String(item.fields.find(field=>componentFieldLabel(field)==="Материал корпуса")?.value??"Чугун"), rating:16};
}

const HYDRAULIC_SPEC_OPTIONS:SpecOption[]=["primarySuctionValve","primaryDischargeValve","primaryCheckValve","secondarySuctionValve","secondaryDischargeValve","secondaryCheckValve"];
export const valveSpecItem=(selection:ValveSelection|null,kind:ValveSelectionKind,circuit:CircuitDnConfig,dn:number,section:SpecSection,position:string,option:SpecOption,collectorMaterial:CollectorMaterial):SpecItem=>{
  if(kind==="ball")return {
    position,name:selection?`Кран шаровой LD Pride 47.${dn}.В-В.Р`:`Кран шаровой LD Pride 47 · ВР/ВР`,
    details:`DN${dn} · PN${circuit.pn} · ${circuit.connection==="threaded"?"Резьбовое ВР/ВР":"Требуется фланцевое соединение"} · Материал: Латунь · Ручка-рычаг`,
    quantity:circuit.totalPumpCount,unit:"шт.",price:selection?.price?.amount??null,equipmentId:selection?.item.id,selectedPn:selection?.rating,
    description:selection?`${circuit.title} · LD Pride 47, латунный кран с ручкой-рычагом`:`${circuit.title} · LD Pride 47 ВР/ВР с ручкой-рычагом по DN, PN и соединению не найден в базе`,
    section,option,technicalStatus:selection?"ready":"unverified",status:selection?.price?"selected":"clarify",
  };
  if(kind==="check"&&circuit.connection==="threaded")return {
    position,name:selection?.item.family??"Обратный клапан с латунным сердечником",
    details:`DN${dn} · PN${circuit.pn} · Резьбовое ВР/ВР`,quantity:circuit.totalPumpCount,unit:"шт.",price:selection?.price?.amount??null,equipmentId:selection?.item.id,selectedPn:selection?.rating,
    description:selection?`${circuit.title} · резьбовой обратный клапан с латунным сердечником`:`${circuit.title} · обратный клапан с латунным сердечником по DN и PN не найден в базе`,
    section,option,technicalStatus:selection?"ready":"unverified",status:selection?.price?"selected":"clarify",
  };
  if(circuit.flangeValveBrand==="reon"&&circuit.connection==="flanged"){
    const series=reonValveFamily(kind,circuit.color);
    const article=selection?.item.fields.find(field=>componentFieldLabel(field)==="Артикул")?.value;
    const customColor=kind==="butterfly"&&circuit.color==="blue";
    const source=selection?.item.fields.find(field=>componentFieldLabel(field)==="Источник")?.value;
    const color=kind==="butterfly"?(customColor?" · синий корпус":" · красный корпус"):"";
    const material=selection?.material?` · ${selection.material}`:"";
    const name=selection?.item.family??(kind==="butterfly"?`Дисковый затвор РЕОН ${series}`:`Обратный клапан РЕОН ${series}`);
    return {position,name,details:`DN${dn} · соединение PN${circuit.pn} · межфланцевое${color}${kind==="butterfly"?" · рукоятка":""}${material}${article?` · ${article}`:""}`,
      quantity:circuit.totalPumpCount,unit:"шт.",price:selection?.price?.amount??null,equipmentId:selection?.item.id,selectedPn:circuit.pn,
      description:selection?`${circuit.title} · ${customColor?"Синий корпус по заказу. Цвет и цену подтверждает поставщик. ":""}${kind==="butterfly"?"По паспорту требуется проверка ответных воротниковых фланцев и их прохода. ":""}${source??""}`:`${circuit.title} · для РЕОН ${series} не подтверждено исполнение DN${dn} PN${circuit.pn}`,
      section,option,technicalStatus:selection&&!customColor?"ready":"unverified",status:selection?.price?"selected":"clarify"};
  }
  const connectionLabel=circuit.connection==="threaded"?"Резьбовое до 2″":"Фланцевое",colorLabel=selection&&componentColor(selection.item)!==circuit.color?`Подобрано совместимое исполнение другого цвета`:(circuit.color==="red"?"Красное исполнение":"Синее исполнение в приоритете"),typeLabel=kind==="butterfly"?"Затвор дисковый":"Клапан обратный",execution=kind==="butterfly"?(dn<=150?"рукоятка":"редуктор"):circuit.connection==="threaded"?"резьбовой":"фланцевый";
  const material=kind==="check"?(selection?.material??checkValveMaterial(collectorMaterial,circuit.connection)):null,materialDetails=material?` · Материал: ${material}`:"";
  return {position,name:selection?.item.family??typeLabel,details:`DN${dn} · PN${circuit.pn} · ${connectionLabel} · ${colorLabel} · ${execution}${materialDetails}`,quantity:circuit.totalPumpCount,unit:"шт.",price:selection?.price?.amount??null,equipmentId:selection?.item.id,description:selection?`${circuit.title} · подобрано из базы комплектующих по DN, PN и материалу коллектора`:`${circuit.title} · точное исполнение по DN, PN, соединению, цвету и материалу коллектора не найдено в базе`,section,option,technicalStatus:selection?"ready":"unverified",status:selection?.price?"selected":"clarify"};
};
export const coreBuildValveSpecItems=(database:ComponentsDatabase,entity:DnEntity,input:InputEntity,secondaryInput:InputEntity,settings:SettingsEntity,dischargeMaterial?:CollectorMaterial,pumps?:readonly Pump[]|null)=>{
  const primary=getCircuitDnConfig(entity,input,settings,false,pumps?.find(p=>p.id===input.selectedPumpId)),secondary=isSecondaryEnabled(settings)?getCircuitDnConfig(entity,secondaryInput,settings,true,pumps?.find(p=>p.id===secondaryInput.selectedPumpId)):null,circuits=[primary,...(secondary?[secondary]:[])].filter((item):item is CircuitDnConfig=>Boolean(item)),collectorMaterial=entity.collectorMaterial??defaultCollectorMaterial(settings);
  return circuits.flatMap(circuit=>{const secondaryCircuit=circuit.id==="secondary",suctionDn=circuit.values[secondaryCircuit?"secondarySuctionValveDn":"suctionValveDn"],dischargeDn=circuit.values[secondaryCircuit?"secondaryDischargeValveDn":"dischargeValveDn"],prefix=secondaryCircuit?"secondary":"primary";
    const suctionKind:ValveSelectionKind=circuit.suctionValveType,dischargeKind:ValveSelectionKind=circuit.dischargeValveType;
    return [
      valveSpecItem(valveForCircuit(database.items,suctionKind,suctionDn,circuit.suction.connection,circuit,collectorMaterial),suctionKind,{...circuit,connection:circuit.suction.connection},suctionDn,"suction",secondaryCircuit?"03.20":"03.10",`${prefix}SuctionValve` as SpecOption,collectorMaterial),
      valveSpecItem(valveForCircuit(database.items,dischargeKind,dischargeDn,circuit.discharge.connection,circuit,dischargeMaterial??collectorMaterial),dischargeKind,{...circuit,connection:circuit.discharge.connection},dischargeDn,"discharge",secondaryCircuit?"04.20":"04.10",`${prefix}DischargeValve` as SpecOption,dischargeMaterial??collectorMaterial),
      valveSpecItem(valveForCircuit(database.items,"check",dischargeDn,circuit.discharge.connection,circuit,dischargeMaterial??collectorMaterial),"check",{...circuit,connection:circuit.discharge.connection},dischargeDn,"discharge",secondaryCircuit?"04.21":"04.11",`${prefix}CheckValve` as SpecOption,dischargeMaterial??collectorMaterial),
    ];
  });
};

export function coreRefreshSuctionSpecification(project:ProjectConfig,database?:ComponentsDatabase,force=false,pumps?:readonly Pump[]|null,automaticInsertions=false):ProjectConfig {
  if(database)database=bindProjectComponents(project,database);
  const spec=project.entities["station-spec"] as SpecEntity;
  const primary=project.entities["system-input"] as InputEntity;
  const managed=spec.items.filter(item=>(item.generatedBy==="suction-line"||item.generatedBy==="discharge-line"));
  // This module belongs to the full workspace. Legacy/test autoHydraulics=false
  // must not disable filling a calculated project; beta has its own workspace.
  // Leave an uncalculated draft intact, but clear stale generated lines if its
  // working point is later invalidated.
  if(!database || (!force&&!isCalculated(primary)&&!managed.length)) {
    const items=checkDischargeSpecPressure(project,checkSuctionSpecPressure(project,spec.items,database,database?.collectorCatalog,pumps),database,database?.collectorCatalog,pumps);
    return JSON.stringify(items)===JSON.stringify(spec.items)?project:{...project,entities:{...project.entities,"station-spec":{...spec,items}}};
  }
  const dn=project.entities["station-dn"] as DnEntity,settings=project.entities["station-settings"] as SettingsEntity,secondary=project.entities["system-input-2"] as InputEntity;
  const valves=buildValveSpecItems(database,dn,primary,secondary,settings,(project.entities["station-collectors"] as CollectorsEntity).discharge.configuration?.material,pumps);
  const base=spec.items.filter(item=>!HYDRAULIC_SPEC_OPTIONS.includes(specificationOption(item) as SpecOption));
  const suctionRows = automaticInsertions
    ? coreBuildSuctionSpec(project,database,database.collectorCatalog,valves,pumps,true)
    : buildSuctionSpec(project,database,database.collectorCatalog,valves,pumps);
  const dischargeRows = automaticInsertions
    ? coreBuildDischargeSpec(project,database,database.collectorCatalog,valves,pumps,true)
    : buildDischargeSpec(project,database,database.collectorCatalog,valves,pumps);
  const suction=replaceSuctionSpec(base,suctionRows);
  const discharge=replaceDischargeSpec(suction,dischargeRows);
  const items=checkDischargeSpecPressure(project,checkSuctionSpecPressure(project,normalizeSpecificationItems([...discharge,...valves]),database,database.collectorCatalog,pumps),database,database.collectorCatalog,pumps);
  // A current selection fingerprint does not guarantee current catalogue prices.
  if(spec.autoHydraulics&&JSON.stringify(items)===JSON.stringify(spec.items))return project;
  return {...project,entities:{...project.entities,"station-spec":{...spec,items,autoHydraulics:true}}};
}

export function getCircuitDnConfig(...args: Parameters<typeof coreGetCircuitDnConfig>): ReturnType<typeof coreGetCircuitDnConfig> {
  return engineeringOperation("getCircuitDnConfig", coreGetCircuitDnConfig, args);
}

registerOperation("getCircuitDnConfig", ["entity","input","settings","secondary","pump"], coreGetCircuitDnConfig);

export function selectValveComponent(...args: Parameters<typeof coreSelectValveComponent>): ReturnType<typeof coreSelectValveComponent> {
  return engineeringOperation("selectValveComponent", coreSelectValveComponent, args);
}

registerOperation("selectValveComponent", ["items","kind","dn","connection","pn","color","collectorMaterial"], coreSelectValveComponent);

export function buildValveSpecItems(...args: Parameters<typeof coreBuildValveSpecItems>): ReturnType<typeof coreBuildValveSpecItems> {
  return engineeringOperation("buildValveSpecItems", coreBuildValveSpecItems, args);
}

registerOperation("buildValveSpecItems", ["database","entity","input","secondaryInput","settings","dischargeMaterial","pumps"], coreBuildValveSpecItems);

export function refreshSuctionSpecification(...args: Parameters<typeof coreRefreshSuctionSpecification>): ReturnType<typeof coreRefreshSuctionSpecification> {
  return engineeringOperation("refreshSuctionSpecification", coreRefreshSuctionSpecification, args);
}

registerOperation("refreshSuctionSpecification", ["project","database","force","pumps"], coreRefreshSuctionSpecification);

export function valvesByDn(...args:Parameters<typeof coreValvesByDn>):ReturnType<typeof coreValvesByDn>{return engineeringOperation("valvesByDn",coreValvesByDn,args);}
registerOperation("valvesByDn",["items","category","dn"],coreValvesByDn);

export function rankValve(...args:Parameters<typeof coreRankValve>):ReturnType<typeof coreRankValve>{return engineeringOperation("rankValve",coreRankValve,args);}
registerOperation("rankValve",["items","kind","dn","connection","pn","color","collectorMaterial"],coreRankValve);
