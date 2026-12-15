import { crvPumpFrameMounting, crvPumpMounting } from "../model-editor/crv-mounting";
import { isRegisteredEvr, preparedPumpCadModel } from "../model-editor/prepared-pump-cad";
import { onisMvCadSource } from "../model-editor/onis-mv-cad";
import type { Pump } from "../pump-catalog";
import { frameTankConnection } from "./tank-connection";
import { VERTICAL_PLACEMENT_REVISION } from "./vertical-placement";
import { frameBaseValues } from "../frame-base-values";
import { flowReviewedMounting } from "./cdm-flow-mounting";
import { channelProjectInputs, placeChannelFrame, channelFrameParts, finishChannelFrame } from "./channel-project";
import { inlineNeedsThroughBolts, pumpFrameOrientation, reviewedChannelMount, reviewedMonoblocFeet } from "./channel-mountings";
import { VERTICAL_CHANNEL_REVISION, verticalFramePump } from "./vertical-channel";
import type { ChannelInputs, ChannelResult } from "./channel-types";
import { tankFrameMounting } from "./tank-mountings";
import { CABINET_MOUNT_REVISION, bentCabinetProfileBoltLength, cabinetBodyForWidth, cabinetFrameWidth } from "./cabinet-mountings";
import { readCabinetDimensions } from "../control-cabinet-dimensions";
import { selectedSmartCabinet, SMART_STAND_REVISION } from "./smart-cabinet";
import { smartBentCabinetParts } from "./smart-cabinet-hardware";
import { specificationMassParts, frameManagedOptions } from "./specification-mass";
import { stationElevationInsertions } from "../station-elevation-insertions";
import { componentField, numeric, componentMass, bindFramePart, pumpFasteners } from "./components";
import { completeDrawingPumpFasteners } from "./reviewed-pump-fasteners";
import type { ComponentItem } from "../component-database-types";
import type { InputEntity, SettingsEntity, SpecEntity, SpecItem } from "../project-config";
import type { CollectorsEntity } from "../collector-project";
import type { StationWork } from "../station-specification";
import { resolveChannelRules } from "./channel-common";
import { applyBentFrameThickness, coreFrameConstructionForPumpMass, automaticFrameItem, BENT_FRAME_3MM_NOTE } from "../frame-selection";
import { coreVisibleSpecificationItems } from "../specification-presentation";
import { DEFAULT_FRAME_RULES, resolveFrameRules, positive, readPumpMountingCad, type Rules, type Part, type PumpInput, type TankInput, type Mounting, type FrameVariant, type Layout, type MassResult, type Issue, type Support, type Eyelet, type FoundationPlate } from "./types";
import { frameAnchors, frameVariants, supportCount } from "./catalog";
import { bentFrameTopHalfWidth, bentPumpDepth, layoutFrame, eyeletHoles, supportHoles } from "./layout";
import { offsetPumpSides } from "./pump-port-elevations";
import { estimateBentFrame, estimatedFrameMounting, pumpPlan, type FrameEstimate } from "./estimate";
import type { ChannelEstimate } from "./channel-estimate";
import { requiredStationMass, stationMass } from "./mass";
import { stationCollectorWaterKg } from "./collector-water";
import { standHardware, chooseLoadHardware } from "./hardware";
import { FRAME_SUPPORT_REVISION, frameSupportCandidates, supportFasteners, supportAssembly, pendingSupportParts, type SupportAssembly } from "./supports";
import { loadChannelSupports } from "./channel-supports";
const object=(v:unknown):Record<string,unknown>=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
const field=componentField,number=numeric,itemMass=componentMass;
const BENT_FRAME_REVISION="bent-frame-pump-fasteners-stand-clearance-v3";
const VERTICAL_FRAME_CONSTRUCTION_REVISION="vertical-frame-bent-under-100-v1";
function verticalPumpMountingEnvelope(pump: Pump | undefined, mounting: Mounting | null): Mounting | null {
  if (!mounting || mounting.cad || !pump || !(isRegisteredEvr(pump.id) || onisMvCadSource(pump.id))) return mounting;
 const profile = preparedPumpCadModel(pump)?.profile;
 if (!profile) return mounting;
 const [a,b] = profile.ports;
 const flow = (a.point[0] + b.point[0]) / 2, row = (a.point[1] + b.point[1]) / 2;
 const [x0,y0,,x1,y1] = profile.bounds, bounds = mounting.bounds;
 return {...mounting,bounds:{
  minX:Math.min(bounds.minX,y0-row),maxX:Math.max(bounds.maxX,y1-row),
  minY:Math.min(bounds.minY,x0-flow),maxY:Math.max(bounds.maxY,x1-flow),
 }};
}

export function readMounting(value:unknown):Mounting|null {
 const m=object(value),b=object(m.bounds);
 if(typeof m.verified!=="boolean"||typeof m.source!=="string"||!m.source||!Array.isArray(m.holes)||!m.holes.length||![b.minX,b.maxX,b.minY,b.maxY].every(v=>typeof v==="number"&&Number.isFinite(v))||Number(b.minX)>=Number(b.maxX)||Number(b.minY)>=Number(b.maxY))return null;
 if(m.holes.some(h=>{const p=object(h);return ![p.x,p.y].every(v=>typeof v==="number"&&Number.isFinite(v))||!(positive(p.diameterMm)||m.scope==="catalogue_layout"&&p.diameterMm===null);} ))return null;
 const cad=readPumpMountingCad(m.cad);
 if(m.cad&&!cad)return null;
 if(cad&&(Math.abs(cad.anchorMm[2]-cad.boundsMm[2])>.15||
  (["minX","minY","maxX","maxY"] as const).some((key,i)=>{
   const coordinate=[1,0,4,3][i];
   return Math.abs(Number(b[key])-cad.boundsMm[coordinate]+cad.anchorMm[coordinate%3])>.05;
  })||cad.pointsMm.length!==m.holes.length||cad.pointsMm.some(([x,y,z],i)=>{
  const h=object((m.holes as unknown[])[i]),[flow,row,support]=cad.anchorMm;
  return Math.abs(y-row-Number(h.x))>.05||Math.abs(x-flow-Number(h.y))>.05||Math.abs(z-support)>.15;
 })))return null;
 const pocket=object(m.rivetHeadPocket),{diameterMm,depthMm}=pocket;
 const flangeSpan=positive(m.flangeFaceToFaceMm)?{flangeFaceToFaceMm:m.flangeFaceToFaceMm}:{};
 const plate=object(m.foundationPlate);
 const foundationPlate:FoundationPlate|undefined=(plate.type==="A"||plate.type==="B")&&positive(plate.heightMm)?{type:plate.type,heightMm:plate.heightMm}:undefined;
 return flowReviewedMounting({verified:m.verified,source:m.source,bounds:b as Mounting["bounds"],holes:m.holes.map((h,i)=>({...object(h),id:`mount-${i}`,owner:"mount"})) as Mounting["holes"],footThicknessMm:number(m.footThicknessMm),clampHeightMm:number(m.clampHeightMm),boltDiameterMm:number(m.boltDiameterMm),...flangeSpan,...(positive(m.datumFromInletMm)?{datumFromInletMm:m.datumFromInletMm}:{}),...(typeof m.layoutNote==="string"?{layoutNote:m.layoutNote}:{}),...(m.drillingRequiresReview===true?{drillingRequiresReview:true}:{}),...(cad?{cad}:{}),...(foundationPlate?{foundationPlate}:{}),...(typeof m.fastenerSource==="string"?{fastenerSource:m.fastenerSource}:{}),...(positive(diameterMm)&&positive(depthMm)?{rivetHeadPocket:{diameterMm,depthMm}}:{})});
}
function optionalPlatePart(pump:PumpInput):Part[] {
 const plate=pump.mounting?.foundationPlate;
 if(!plate||!pump.count)return [];
 return [{id:`frame/pump-${pump.circuit}-foundation-plate`,role:"pump-plate",massRole:"frame",
  name:`Плита-основание CNP TD ${plate.type}`,quantity:pump.count,unitMassKg:null,unitPriceRub:null,source:pump.mounting!.source}];
}
export type FrameResult={version:string;status:"ready"|"incomplete"|"unsupported";variant:FrameVariant|null;layout:Layout|null;parts:Part[];mass:MassResult|null;issues:Issue[];liftingApproved:boolean;rules:Rules;sourceFingerprint:string;channel?:ChannelResult;estimate?:FrameEstimate;vibrationSupports?:SupportAssembly};
export type FrameWork={work:StationWork;pumps:PumpInput[];tank:TankInput|null;cabinetWidth:number|null;components:ComponentItem[];base:Part[];result:FrameResult;maxPumpMassKg:number|null;thicknessMm:3|4|5|null;channelProfileCode?:string;channelInputs?:ChannelInputs;channelEstimate?:ChannelEstimate};
export function beginFrame(work:StationWork,rules:Rules=DEFAULT_FRAME_RULES):FrameWork {
 rules=resolveFrameRules(rules);
 work=frameTankConnection(work);
 const p=work.next,s=p.entities["station-settings"] as SettingsEntity,spec=p.entities["station-spec"] as SpecEntity;
 const baseFrame=s.baseValues?.values.preferences.frame;
 if(baseFrame)rules={...rules,channel:resolveChannelRules({...rules.channel,...baseFrame,verticalPumpSuctionOffsetMm:frameBaseValues(baseFrame).verticalPumpSuctionOffsetMm})};
 const components=work.resources.components?.items??[],collectors=p.entities["station-collectors"] as CollectorsEntity;
 const active=s.stationType==="combined"||s.stationType==="fire"&&s.jockeyPump;
 const inputs=[p.entities["system-input"],...(active?[p.entities["system-input-2"]]:[])] as InputEntity[];
 const pumps:PumpInput[]=inputs.map((input,i)=>{
  const pump=work.resources.pumps?.find(v=>v.id===input.selectedPumpId),extra=components.find(c=>field(c,"FRAME_PUMP_ID")===pump?.id);
  const circuit=i?collectors?.discharge?.configuration?.secondary:collectors?.discharge?.configuration?.primary;
  const data=object(pump?.mounting),plate=object(data.optionalFoundationPlate);
  const mounting=readMounting(field(extra,"FRAME_MOUNTING"))??crvPumpFrameMounting(pump)??
   verticalPumpMountingEnvelope(pump,completeDrawingPumpFasteners(pump,readMounting(data.frameV1??plate.frameV1)));
  return {id:pump?.id??`missing-${i}`,name:pump?.model??"Насос не выбран",type:pump?.type,orientation:pumpFrameOrientation(pump),count:(input.workingPumpCount??0)+(input.reservePumpCount??0),massKg:pump?.weightKg??(pump && crvPumpMounting(pump)?.article==="74121730"?92:null),spacingMm:circuit?.spacing??null,mounting,circuit:(i?2:1) as 1|2,plan:pumpPlan(pump)};
 });
 const cabinetRow=spec.items.find(v=>v.option==="controlCabinet"),cabinetWidth=cabinetFrameWidth(work);
 const tankRow=coreVisibleSpecificationItems(spec,s).find(v=>v.option==="membraneTank"||v.hydraulicPart?.role==="tank"),tankItem=components.find(c=>c.id===tankRow?.equipmentId);
 const tank=s.membraneTank&&[50,80,100].includes(s.membraneTankVolume??0)?{id:tankRow?.equipmentId??"tank",volumeL:s.membraneTankVolume!,dryMassKg:itemMass(tankItem),mounting:readMounting(tankFrameMounting(tankItem,s.membraneTankVolume!))}:null;
 const base=specificationMassParts(work);
 const maxPumpMassKg=pumps.every(p=>positive(p.massKg))?Math.max(...pumps.map(p=>p.massKg!)):null;
 const result:FrameResult={version:rules.version,status:"incomplete",variant:null,layout:null,parts:[],mass:null,issues:[],liftingApproved:false,rules:structuredClone(rules),sourceFingerprint:JSON.stringify([rules,BENT_FRAME_REVISION,FRAME_SUPPORT_REVISION,CABINET_MOUNT_REVISION,VERTICAL_PLACEMENT_REVISION,
  ...(pumps.every(verticalFramePump)?[VERTICAL_CHANNEL_REVISION,VERTICAL_FRAME_CONSTRUCTION_REVISION]:[]),inputs,pumps,base,tank,cabinetRow?.equipmentId,cabinetRow?.cabinetDimensions,collectors?.discharge?.configuration,cabinetWidth,...(s.bentFrameThickness==="3"?["bent-3"]:[]),...(!s.cabinetSeparate&&selectedSmartCabinet(work)?[SMART_STAND_REVISION,selectedSmartCabinet(work)]:[])])};
 for(const pump of pumps.filter(p=>p.count>0&&p.mounting?.foundationPlate))
  result.issues.push({code:"pump-foundation-plate",message:`${pump.name}: компоновка с отдельно заказываемой плитой ${pump.mounting!.foundationPlate!.type}. Для выпуска рамы подтвердите поставку, массу плиты, крепёж и доступ для монтажа.`,blocking:true});
 if(spec.items.some(row=>row.option==="frame"&&!automaticFrameItem(row)))result.issues.push({code:"manual-frame",message:"Ручная рама сохранена: требуется проверка применимости новой компоновки",blocking:true});
 return {work,pumps,tank,cabinetWidth,components,base,result,maxPumpMassKg,thicknessMm:null,channelInputs:channelProjectInputs(work)};
}
export function selectFrameConstruction(state:FrameWork):FrameWork {
 const settings=state.work.next.entities["station-settings"] as SettingsEntity;
 const construction=applyBentFrameThickness(coreFrameConstructionForPumpMass(state.maxPumpMassKg),settings.bentFrameThickness);
 if(!construction){
  state.result.issues.push({code:"pump-mass",message:"Нет подтверждённой массы каждого активного насоса",blocking:true});
  return state;
 }
 const thickness=construction.sheetThicknessMm;
 if(thickness && state.pumps.length===2){
  const seats=state.pumps.map(p=>{
   const bolt=pumpFasteners(p.mounting,thickness,1,`pump-${p.circuit}`,state.components).parts[0]?.fastening;
   return {mounting:p.mounting,liftMm:bolt?.supportLift??bolt?.head??0};
  });
  const offsets=offsetPumpSides(state.work.next,state.work.resources.pumps??[],state.work.resources.components??undefined,seats);
  if(Object.keys(offsets).length){
   state.pumps=state.pumps.map(p=>p.circuit===2?{...p,centerOnFrame:true}:p);
   state.result.sourceFingerprint=JSON.stringify([state.result.sourceFingerprint,"center-height-offset-pump",offsets]);
  }
 }
 if(!thickness){
  state.channelProfileCode=construction.code;
  if(settings.bentFrameThickness==="3")state.result.issues.push({code:"bent-frame-thickness",message:"Толщина листа 3 мм применяется к гнутой раме. По массе насосов выбран швеллер.",blocking:false});
  return state;
 }
 const inlineThrough=state.pumps.filter(p=>p.type==="inline"&&inlineNeedsThroughBolts(p.mounting));
 if(inlineThrough.length){
  state.channelProfileCode="channel-8p";
  for(const p of inlineThrough)state.result.issues.push({code:"frame-inline-through-bolts",
   message:`${p.name}: для болтов М${p.mounting!.boltDiameterMm} выбран швеллер со сквозным креплением.`,blocking:false});
  return state;
 }

 const monoblocs=state.pumps.filter(p=>{
  const pump=state.work.resources.pumps?.find(v=>v.id===p.id),mount=reviewedChannelMount(pump,p.mounting);
  return !!mount&&reviewedMonoblocFeet(p.id,mount);
 });
 const width=Math.min(state.result.rules.widthMm,DEFAULT_FRAME_RULES.widthMm);
 const flatHalf=bentFrameTopHalfWidth(width,thickness);
 const vertical=state.pumps.every(verticalFramePump);
 const candidates=vertical?state.pumps.filter(p=>p.mounting?.verified):monoblocs;
 const incompatible=candidates.filter(p=>{
  const mounting=p.mounting!;
  const fastening=pumpFasteners(mounting,thickness,1,`pump-${p.circuit}`,state.components).parts[0]?.fastening;
  const y=bentPumpDepth(p,state.result.rules);
  return mounting.holes.some(h=>Math.abs(h.y+y)+Math.max(h.diameterMm??0,fastening?.hole??0,fastening?.headDiameter??0)/2>flatHalf);
 });
 if(incompatible.length){
  state.channelProfileCode="channel-8p";
  for(const p of incompatible)state.result.issues.push({code:vertical?"frame-vertical-width":"frame-monobloc-width",message:`${p.name}: крепление выходит за плоскую часть гнутой рамы. ${vertical?"Выбрана швеллерная рама.":"Выбран швеллер 8П."}`,blocking:false});
  return state;
 }
 state.thicknessMm=thickness;
 if(thickness===3)state.result.issues.push({code:"bent-frame-thickness",message:BENT_FRAME_3MM_NOTE,blocking:true});
 state.pumps=state.pumps.map(p=>{
  if(!monoblocs.includes(p))return p;
  const mounting=p.mounting!;
  const message=`${p.name}: высота зажима ${mounting.clampHeightMm??mounting.footThicknessMm} мм принята для расчёта крепежа по согласованному допущению. Монтаж требует проверки.`;
  state.result.issues.push({code:"pump-mounting-reference",message,blocking:true});
  return {...p,mounting:{...mounting,fastenerSource:`${mounting.source}. ${message}`}};
 });
 return state;
}
export function placeFrame(state:FrameWork):FrameWork {
 if(state.channelProfileCode)return placeChannelFrame(state);
 if(state.result.status==="unsupported")return state;
 const r=state.result,separate=(state.work.next.entities["station-settings"] as SettingsEntity).cabinetSeparate===true;
 const layout=layoutFrame(state.pumps,state.cabinetWidth,state.tank,r.rules,separate,selectedSmartCabinet(state.work));
 if(state.thicknessMm&&state.pumps.every(verticalFramePump)){
  const incompatibilities=layout.issues.filter(i=>["frame-length","tank-width","stand-placement","pump-count","pump-width"].includes(i.code));
  const flatHalf=bentFrameTopHalfWidth(Math.min(r.rules.widthMm,DEFAULT_FRAME_RULES.widthMm),state.thicknessMm);
  if(layout.holes.some(h=>h.owner==="tank"&&Math.abs(h.y)+(h.diameterMm??0)/2>flatHalf)&&!incompatibilities.some(i=>i.code==="tank-width"))
   incompatibilities.push({code:"tank-width",message:"Крепление бака выходит за плоскую часть гнутой рамы.",blocking:true});
  if(incompatibilities.length){
   state.channelProfileCode="channel-8p";
   state.thicknessMm=null;
   r.issues=r.issues.filter(i=>i.code!=="bent-frame-thickness");
   r.issues.push({code:"frame-vertical-channel-fallback",message:`Выбрана швеллерная рама. ${incompatibilities.map(i=>i.message).join(" ")}`,blocking:false});
   return placeChannelFrame(state);
  }
 }
 r.layout=layout;
 r.issues.push(...r.layout.issues);
 if(r.layout.issues.some(i=>i.code==="mounting")&&state.thicknessMm){
  const estimate=estimateBentFrame(state.pumps,state.tank,r.rules,separate);
  if(estimate)r.estimate=estimate;
  else r.issues.push({code:"frame-estimate",message:"Для предварительного подбора гнутой заготовки нужны габариты насосов и актуальный шаг ряда, который укладывается в стандартные длины рамы до 2000 мм.",blocking:true});
 }
 return state;
}
export function selectFrameVariant(state:FrameWork):FrameWork {
 if(state.channelProfileCode)return state;
 const length=state.result.layout?.lengthMm??state.result.estimate?.lengthMm;if(!length||!state.thicknessMm)return state;
 const settings=state.work.next.entities["station-settings"] as SettingsEntity,color=settings.stationType==="fire"||settings.stationType==="combined"?"red":"blue";
 const calculated=frameVariants(frameAnchors(state.components),state.result.rules.priceWidthTransferApproved).find(v=>v.lengthMm===length&&v.thicknessMm===state.thicknessMm&&v.color===color)!;
 const published=state.components.find(c=>c.id===calculated.id),data=object(field(published,"FRAME_VARIANT"));
 state.result.variant={...calculated,massKg:number(data.massKg),...(typeof data.cad==="string"?{cad:data.cad}:{}),...(typeof data.stl==="string"?{stl:data.stl}:{}),...(typeof data.hash==="string"?{hash:data.hash}:{}),...(Array.isArray(data.boundsMm)&&data.boundsMm.length===6&&data.boundsMm.every(v=>typeof v==="number"&&Number.isFinite(v))?{boundsMm:data.boundsMm as number[]}: {})};
 if(!published)state.result.issues.push({code:"catalog",message:"Размер рамы рассчитан, но позиция ещё не опубликована в закреплённом каталоге",blocking:true});
 return state;
}
const bindPart=bindFramePart;
export function frameParts(state:FrameWork):FrameWork {
 const plates=state.pumps.flatMap(optionalPlatePart);
 if(state.channelProfileCode){
  channelFrameParts(state);
  state.result.parts.push(...plates);
  return state;
 }
 const r=state.result,v=r.variant,l=r.layout;if(!v)return state;
 const blank:Part={id:"frame/body",role:"frame",name:`Рама гнутая 410×${v.lengthMm}×${v.thicknessMm}, ${v.color==="blue"?"синяя":"красная"}`,quantity:1,unitMassKg:v.massKg,unitPriceRub:v.price.transferApproved?v.price.value:null,componentId:v.id,source:v.price.rule};
 if(r.estimate){
  r.parts=[{...blank,source:r.estimate.note+" Цена и масса каталожной заготовки до сверления. " + v.price.rule},estimatedFrameMounting,...plates];
  return state;
 }
 if(!l)return state;
 const separate=(state.work.next.entities["station-settings"] as SettingsEntity).cabinetSeparate;
 const planned=readCabinetDimensions((state.work.next.entities["station-spec"] as SpecEntity).items.find(i=>i.option==="controlCabinet"&&i.quantity>0)?.cabinetDimensions);
 const native=planned?cabinetBodyForWidth(planned.widthMm,planned.heightMm,planned.depthMm).native:undefined;
 const bodyMountKnown=l.smartStands?!!l.cabinetMount:!planned||!!native;
 if(!separate&&!bodyMountKnown)r.issues.push({code:"cabinet-mounting",message:"Крепление корпуса ШУ к стойкам требует точной монтажной схемы.",blocking:true});
 const parts:Part[]=[blank,...plates,...(separate?[]:l.smartStands?smartBentCabinetParts(l.cabinetMount,state.components):standHardware(l.profiles,state.cabinetWidth!,bodyMountKnown,bentCabinetProfileBoltLength(native?.mountingStackMm??1)))];
 for(const p of state.pumps){
  const count=(p.mounting?.holes.length??4)*p.count;
  const fasteners=pumpFasteners(p.mounting,v.thicknessMm,count,`pump-${p.circuit}`,state.components);
  parts.push(...fasteners.parts);
  if(fasteners.issue)r.issues.push({code:"pump-fasteners",message:`${p.name}: ${fasteners.issue}`,blocking:true});
 }
 // Tank mounting hardware is owned by the tank hydraulic assembly and is counted once.
 r.parts=parts.map(p=>p.role==="pump-plate"?p:bindPart(p,state.components));
 // Receiving rivet bores differ from the clearance holes in pump feet.
 const pendingDrilling=new Set(state.pumps.filter(p=>p.mounting?.drillingRequiresReview).map(p=>String(p.circuit)));
 l.holes=l.holes.map(h=>{
  if(h.owner.startsWith("stand-"))return {...h,diameterMm:11};
  const circuit=/^pump-(\d+)-/.exec(h.owner)?.[1];
  if(circuit&&pendingDrilling.has(circuit))return {...h,diameterMm:null};
  const fastening=circuit?r.parts.find(p=>p.id===`frame/pump-${circuit}-bolts`)?.fastening:undefined;
  return fastening?{...h,diameterMm:fastening.hole}:h;
 });
 const flatHalf=bentFrameTopHalfWidth(v.widthMm,v.thicknessMm);
 if(l.holes.some(h=>h.diameterMm&&(Math.abs(h.y)+h.diameterMm/2>flatHalf||h.x<h.diameterMm/2||h.x+h.diameterMm/2>v.lengthMm)))
  r.issues.push({code:"frame-drilling",message:"Монтажное отверстие выходит на гиб или за край листа рамы. Требуется изменить размещение или основание; такое отверстие в 3D не вырезается.",blocking:true});
 for(const p of r.parts.filter(p=>!p.componentId)){
  const missing=[p.unitPriceRub===null?"цены":null,p.unitMassKg===null?"массы":null].filter(Boolean).join(" и ");
  const note=p.specified&&missing?`Размеры заданы, нет каталожных данных ${missing}.`:"Не найдена однозначная каталожная позиция.";
  r.issues.push({code:"unbound-component",message:p.name+". "+note,blocking:!p.specified});
 }
 return state;
}
/** Reattach the current commercial rows to a verified, physically identical route. */
export function reuseWeighedFrame(input:FrameWork, previous:FrameWork, output:FrameWork):FrameWork {
 const result = {...input.result,mass:output.result.mass};
 if (previous.work === output.work) return {...input,result};
 const project=input.work.next, spec=project.entities["station-spec"] as SpecEntity;
 const priorRows=(output.work.next.entities["station-spec"] as SpecEntity).items;
 const rows=spec.items.filter(row=>!row.elevationInsertion).map((row,index)=>{
  const routed=priorRows[index];
  const price=row.elevationCollectorAdjustment ? row.elevationCollectorAdjustment.originalPrice : row.price;
  if (routed.elevationCollectorAdjustment) {
   const adjustment=routed.elevationCollectorAdjustment;
   return {...routed,price:price==null || routed.price===null ? null : price-adjustment.removedRub,
    elevationCollectorAdjustment:{...adjustment,originalPrice:price??null}};
  }
  return row.elevationCollectorAdjustment ? {...routed,price} : row;
 });
 rows.push(...priorRows.slice(rows.length));
 const work={...input.work,next:{...project,entities:{...project.entities,"station-spec":{...spec,items:rows,frameCalculation:result}}}};
 return {...input,work,result,base:specificationMassParts(work)};
}
export function weighFrame(state:FrameWork):FrameWork {
 const spec=state.work.next.entities["station-spec"] as SpecEntity;
 const placed={...state.work.next,entities:{...state.work.next.entities,"station-spec":{...spec,frameCalculation:state.result}}};
 const routed=stationElevationInsertions(placed,state.work.resources.pumps,state.work.resources.components);
 if(routed!==placed){
  state.work={...state.work,next:routed};
  state.base=specificationMassParts(state.work);
 }
 const parts=state.result.issues.some(i=>i.code==="manual-frame")?state.base:[...state.base,...state.result.parts];
 const waterKg=stationCollectorWaterKg(state.work.next,state.work.resources.components?.collectorCatalog);
 state.result.mass=stationMass(parts,requiredStationMass(state.work.next),waterKg);
 return state;
}
export function loadFrame(state:FrameWork):FrameWork {
 if(state.result.issues.some(i=>i.code==="manual-frame"))return state;
 if(state.channelProfileCode)return loadChannelSupports(state);
 const r=state.result;if(!r.layout?.lengthMm)return state;
 const standardSupports=state.pumps.every(p=>p.type==="vertical_multistage"||p.type==="horizontal_multistage"||p.type==="end_suction");
 const supports=standardSupports?frameSupportCandidates(state.components):state.components.flatMap(c=>{const s=field(c,"FRAME_SUPPORT");return s?[s as Support]:[];}),eyes=state.components.flatMap(c=>{const e=field(c,"FRAME_EYELET");return e?[e as Eyelet]:[];});
 const count=supportCount(r.layout.lengthMm);
 const selected=chooseLoadHardware([...state.base,...r.parts],count,supports,eyes,r.rules,(diameter,quantity,kind)=>kind==="support"&&standardSupports?supportFasteners(diameter,quantity,state.components):["Шайба",...(kind==="support"?["Гровер"]:[]),"Гайка"].map((name,i)=>bindPart({id:`frame/${kind}-hardware-${i}`,role:`${kind}-hardware`,name:`${name} М${diameter}`,quantity,unitMassKg:null,unitPriceRub:null},state.components)),requiredStationMass(state.work.next),r.mass?.waterKg??null);
 r.parts.push(...selected.parts);r.mass=selected.mass;r.liftingApproved=selected.liftingApproved;
 r.issues.push(...selected.diagnostics.map(message=>({code:"loads",message,blocking:true})));
 if(standardSupports&&selected.support){
  r.vibrationSupports=supportAssembly(selected.support,count,selected.mass.loadKg!,selected.parts,state.components);
  r.parts.find(p=>p.id==="frame/supports")!.source+=` Нагрузка с учётом воды и правил запаса ${selected.mass.loadKg!.toFixed(3)} / ${count} = ${(selected.mass.loadKg!/count).toFixed(3)} кг/опору; допускается ${selected.support.capacityKg} кг. Два комплекта крепежа на каждую опору.`;
 }
 if(standardSupports&&!selected.support){r.parts.push(...pendingSupportParts(count));r.mass=stationMass([...state.base,...r.parts],requiredStationMass(state.work.next),selected.mass.waterKg);}
 if(selected.support&&r.variant){const holes=supportHoles(r.layout,supportCount(r.layout.lengthMm),selected.support.threadMm+1,r.variant);if(holes){r.layout.holes.push(...holes);r.layout.supports=holes.map(h=>({id:h.id,kind:"support",x:h.x,y:h.y}));}else r.issues.push({code:"support-holes",message:"Не удалось разместить крепления виброопор на нижних полках рамы без пересечений",blocking:true});}
 if(selected.eyelet){const holes=eyeletHoles(r.layout,r.rules,selected.eyelet.threadMm+1,selected.eyelet.baseDiameterMm??0);if(holes){r.layout.holes.push(...holes);r.layout.eyelets=holes.map(h=>({id:h.id,kind:"eyelet",x:h.x,y:h.y}));}else{r.liftingApproved=false;r.issues.push({code:"eyelet-holes",message:"Не удалось разместить рым-болты без пересечения крепежа",blocking:true});}}
 return state;
}
export function finishFrame(state:FrameWork):StationWork & {frameResult:FrameResult} {
 if(state.result.channel)return finishChannelFrame(state);
 const r=state.result;if(r.status!=="unsupported")r.status=r.variant&&r.layout?.lengthMm&&positive(r.mass?.loadKg)&&r.parts.every(p=>!!p.componentId)&&!r.issues.some(i=>i.blocking)?"ready":"incomplete";
 const spec=state.work.next.entities["station-spec"] as SpecEntity;
 const manual=spec.items.some(row=>row.option==="frame"&&!automaticFrameItem(row));
 const rows:SpecItem[]=r.parts.map((p,i)=>{
  // A known M8×25 bolt does not become undefined because another part lacks data.
  const specified=!!p.componentId||p.specified===true;
  const placementNotes=r.issues.filter(issue=>(p.role==="frame"&&r.estimate)||
   (!p.role.startsWith("pump-")&&["stand-placement","stand-pitch","frame-drilling"].includes(issue.code))||
   (["pump-foundation-plate","pump-mounting-reference","mounting-reference","bent-frame-thickness"].includes(issue.code)&&p.role==="frame")||
   (issue.code==="cabinet-mounting"&&(p.role==="frame"||p.role==="cabinet-body-mount"))).map(issue=>issue.message);
  const layoutNote=p.role==="frame"&&r.layout?.stationAlignment
   ? `Насосная установка ${r.layout.stationAlignment==="centered"?"центрирована на раме":"размещена под крепление шкафа"}; смещение ${r.layout.stationOffsetMm?.toFixed(1)} мм.${r.layout.standDistanceMm!==null?` Шаг стоек ${r.layout.standDistanceMm} мм, ${r.layout.profiles?"два поперечных профиля":"прямое крепление"}.`:""}` : "";
  return {position:`05.${String(i+1).padStart(3,"0")}`,name:p.name,quantity:p.quantity,unit:"шт.",price:p.unitPriceRub,equipmentId:p.componentId,section:"frame",generatedBy:"station",assemblyRole:p.id,...(p.role==="frame"?{option:"frame" as const}:{}),details:[p.source??(specified?"Задано правилом комплектации рамы":"Не определено исполнение"),layoutNote,...placementNotes].filter(Boolean).join(" "),description:p.source,status:specified?"selected":"clarify",technicalStatus:specified&&!placementNotes.length?"ready":"incomplete",technicalNotes:[...placementNotes,...(specified?[]:r.issues.filter(issue=>issue.message.includes(p.name)||p.role.startsWith("pump-")&&issue.code==="pump-fasteners").map(issue=>issue.message))],sourceFingerprint:r.sourceFingerprint};
 });
 const items=manual?spec.items:[...spec.items.filter(row=>!(frameManagedOptions.has(row.option??"")&&row.generatedBy==="station")&&row.option!=="frame"&&!row.assemblyRole?.startsWith("frame/")),...(rows.length?rows:[{position:"05.01",option:"frame" as const,name:"Рама насосной установки",quantity:0,price:null,section:"frame" as const,generatedBy:"station" as const,details:r.issues.map(i=>i.message).join("; "),status:"clarify" as const,technicalStatus:"incomplete" as const}])];
 return {...state.work,frameResult:r,next:{...state.work.next,entities:{...state.work.next.entities,"station-spec":{...spec,items,frameCalculation:r}}}};
}
