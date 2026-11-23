import type { Pump } from "../pump-catalog";
import type { PumpDetailSection } from "./pump-card-presentation";

/** Show base holes independently of flange drilling and of frame width checks. */
export function pumpMountingSection(pump:Pump):PumpDetailSection|null {
 const plate=pump.mounting?.optionalFoundationPlate as Record<string,unknown>|undefined;
 const grid=pump.mounting?.frameV1;
 const data=grid??plate?.frameV1 as typeof grid;
 const isPlate=!!plate&&data!==grid;
 const pattern=pump.mounting?.holePattern as {axialMm?:number;transverseMm?:number;count?:number;openingMm?:number|number[];shape?:string;firstRowFromInletMm?:number;firstRowBasis?:string;source?:string;openingSource?:string;referenceSlotWidthMm?:number;referenceSlotSource?:string}|undefined;
 const mm=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)?n.toLocaleString("ru-RU",{maximumFractionDigits:2})+" мм":"Нет данных";
 const opening=Array.isArray(pattern?.openingMm)
  ? pattern.openingMm.map(v=>v.toLocaleString("ru-RU",{maximumFractionDigits:2})).join(" × ")+" мм"
  : mm(pattern?.openingMm);
 if(!grid&&typeof plate?.fitConflict==="string")return {id:"mounting",title:"Монтажная сетка основания",rows:[],note:plate.fitConflict};
 if(!data||typeof data!=="object"||Array.isArray(data)||data.verified!==true||!Array.isArray(data.holes))return pattern ? {
  id:"mounting",title:"Монтажная сетка основания",note:"Размеры по чертежу. Положение сетки относительно насоса требует уточнения.",
  rows:[
   {key:"mountingPitchTransverse",label:"Шаг отверстий поперёк потока",value:mm(pattern.transverseMm),origin:pattern.source},
   {key:"mountingPitchFlow",label:"Шаг отверстий вдоль потока",value:mm(pattern.axialMm),origin:pattern.source},
   {key:"mountingCount",label:"Отверстий в основании",value:String(pattern.count??"Нет данных"),origin:pattern.source},
   {key:"mountingBore",label:"Размер монтажных отверстий",value:opening,origin:pattern.openingSource??pattern.source},
  ],
 } : null;
 const holes=data.holes.filter((h):h is {x:number;y:number;diameterMm:number|null}=>!!h&&typeof h==="object"&&!Array.isArray(h)&&typeof h.x==="number"&&Number.isFinite(h.x)&&typeof h.y==="number"&&Number.isFinite(h.y));
 if(holes.length<2||holes.length!==data.holes.length)return null;
 const pitch=(key:"x"|"y")=>Math.max(...holes.map(h=>h[key]))-Math.min(...holes.map(h=>h[key]));
 const fit=plate?.pumpMountingPitch as {valueMm?:number;source?:{title:string;page:number}}|undefined;
 const bores=[...new Set(holes.map(h=>h.diameterMm))];
 const origin=typeof data.source==="string"?data.source:undefined;
 return {id:"mounting",title:"Монтажная сетка основания",rows:[
  {key:"mountingPitchTransverse",label:"Шаг отверстий поперёк потока",value:mm(pitch("x")),origin},
  {key:"mountingPitchFlow",label:"Шаг отверстий вдоль потока",value:mm(pitch("y")),origin},
  {key:"mountingCount",label:"Отверстий в основании",value:String(holes.length),origin},
  {key:"mountingBore",label:isPlate?"Диаметр отверстий плиты под раму":pattern?.shape==="пазы"?"Размер пазов в лапах":"Диаметр отверстий в лапах",
   value:pattern?.openingMm ? opening : bores.map(mm).join(" / "),origin:pattern?.openingSource??origin},
  ...(pattern?.firstRowFromInletMm ? [{key:"mountingFirstRow",label:"Первый ряд отверстий от входного торца",value:mm(pattern.firstRowFromInletMm),origin:[pattern.firstRowBasis,pattern.source].filter(Boolean).join(". ")}] : []),
  ...(pattern?.referenceSlotWidthMm ? [{key:"mountingReferenceSlot",label:"Ширина пазов по справочному STEP",value:mm(pattern.referenceSlotWidthMm),origin:pattern.referenceSlotSource}] : []),
  ...(isPlate?[{key:"foundationPlate",label:"Заказываемая плита CNP",value:`${plate.type} · высота ${mm(plate.heightMm)}`,origin}]:[]),
  ...(isPlate&&fit?.valueMm&&fit.source?[{key:"pumpToPlatePitch",label:"Шаг креплений насоса к плите B5",value:mm(fit.valueMm),
   origin:`${fit.source.title}, стр. ${fit.source.page}. Шаг проверен по STEP.`}]:[]),
  {key:"mountingClamp",label:"Монтажная высота под болт",value:mm(data.clampHeightMm??data.footThicknessMm),origin},
  {key:"mountingBolt",label:"Резьба крепления к раме",value:typeof data.boltDiameterMm==="number"&&data.boltDiameterMm>0?"M"+data.boltDiameterMm:"Нет данных",origin:typeof data.fastenerSource==="string"?data.fastenerSource:origin},
 ],...(isPlate?{note:"Плита заказывается отдельно. В расчёт рамы передана её наружная сетка. Крепёж и масса плиты требуют подтверждения."}:typeof data.note==="string"?{note:data.note}:{})};
}
