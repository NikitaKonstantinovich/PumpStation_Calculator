import allowed from "../../data/frame-catalog-import.json";
import dimensions from "../../data/frame-support-hardware.json";
import shapes from "../../data/fastener-shapes.json";
import { withComponentMasses } from "../component-mass-catalog";
import type { ComponentItem } from "../component-database-types";
import { bindFramePart, componentField, componentMass, componentPrice } from "./components";
import { positive, type Part, type Support } from "./types";

export const FRAME_SUPPORT_REVISION="frame-vibration-supports-2026-11-17-v2-bent-feet";
type Cad={source:string;sourceHash:string;meshUrl:string;bounds:[number,number,number,number,number,number]};
export type SupportHardware={version:1;diameter:number;nut:number;washer:number;spring:number;springInner:number;springOuter:number;flats:number;washerInner:number;washerOuter:number;parts:Record<"washer"|"spring"|"nut",{id?:string;name:string}>};
export type SupportAssembly={version:1;count:number;support:Support;loadPerSupportKg:number;hardware:SupportHardware;cad?:Cad};
const permitted=allowed.items.filter(i=>/^frame-support-[1-8]$/.test(i.id)) as unknown as ComponentItem[];

/** Only the eight user-supplied models, preserving catalogue identity and CAD. */
export function frameSupportCandidates(items:ComponentItem[]):Support[]{
 return withComponentMasses(items.filter(i=>permitted.some(p=>p.id===i.id&&p.family===i.family)),false).flatMap(item=>{
  const support=componentField(item,"FRAME_SUPPORT") as Support|undefined;
  return support&&support.id===item.id?[{...support,massKg:componentMass(item)??support.massKg,priceRub:componentPrice(item)??support.priceRub,
   source:[support.source,componentField(item,"Источник цены")].filter(Boolean).join("; ")}]:[];
 });
}
export function supportFasteners(diameter:number,quantity:number,items:ComponentItem[]):Part[]{
 return ([['washer','Шайба'],['spring','Гровер'],['nut','Гайка']] as const).map(([kind,label])=>{
  const part:Part={id:`frame/support-${kind}`,role:"support-hardware",name:`${label} М${diameter}`,quantity,unitMassKg:null,unitPriceRub:null,specified:true,
   source:"Два комплекта на виброопору: шайба, гровер и гайка на каждой стороне; резьба по виброопоре."};
  const bound=bindFramePart(part,items);
  if(bound.componentId||kind!=="spring")return {...bound,source:[part.source,bound.source].filter(Boolean).join(" ")};
  const d=dimensions.rows.find(r=>r.diameter===diameter);
  return d?{...part,unitMassKg:Math.PI*(d.springOuter**2-d.springInner**2)/4*d.spring*7.85e-6,
   source:part.source+` DIN 127 B; расчётная масса кольца по номинальным размерам, без вычета разреза, плотность стали 7850 кг/м³. Цена не задана. ${d.source}`} :part;
 });
}
export function pendingSupportParts(count:number):Part[]{
 return [{id:"frame/supports",role:"supports",name:"Виброопоры — требуется подбор по мокрой массе",quantity:count,unitMassKg:null,unitPriceRub:null},
  ...["Шайба","Гровер","Гайка"].map((name,i)=>({id:`frame/support-pending-${i}`,role:"support-hardware",name:`${name} по резьбе виброопоры — уточнить`,quantity:count*2,unitMassKg:null,unitPriceRub:null}))];
}
export function supportAssembly(support:Support,count:number,load:number,parts:Part[],items:ComponentItem[]):SupportAssembly|undefined{
 const d=dimensions.rows.find(r=>r.diameter===support.threadMm),shape=shapes.rows.find(r=>r.d===support.threadMm);
 if(!d||!shape||!positive(support.heightMm)||!positive(support.diameterMm))return;
 const hardware:SupportHardware={version:1,diameter:d.diameter,nut:d.nut,washer:d.washer,spring:d.spring,springInner:d.springInner,springOuter:d.springOuter,
  flats:shape.flats,washerInner:shape.washerInner,washerOuter:shape.washerOuter,
  parts:Object.fromEntries((["washer","spring","nut"] as const).map(k=>{const p=parts.find(p=>p.id===`frame/support-${k}`)!;return [k,{id:p.componentId,name:p.name}];})) as SupportHardware["parts"]};
 const raw=componentField(items.find(i=>i.id===support.id),"FRAME_CAD") as Cad|undefined;
 const expected=componentField(permitted.find(i=>i.id===support.id),"FRAME_CAD") as Cad|undefined;
 const cad=raw?.sourceHash===expected?.sourceHash&&raw?.meshUrl===expected?.meshUrl?raw:undefined;
 return {version:1,count,support:structuredClone(support),loadPerSupportKg:load/count,hardware,...(cad?{cad:structuredClone(cad)}:{})};
}
