import shapes from "../../data/fastener-shapes.json";
import type { ComponentItem } from "../component-database-types";
import type { FrameHardware } from "../model-editor/frame-hardware";
import type { Mounting } from "./types";
import { componentField as field, componentPrice, numeric } from "./components";

type Rivet={verified:boolean;source:string;threadMm:number;gripMinMm:number;gripMaxMm:number;headThicknessMm:number;installedProjectionMm:number;holeDiameterMm:number;headDiameterMm:number;maxEngagementMm?:number|null};
const name=(i:ComponentItem)=>String(field(i,"Наименование")??i.family);
const positive=(n:unknown):n is number=>typeof n==="number"&&Number.isFinite(n)&&n>0;
export const channelRivetData=(item:ComponentItem):Rivet|undefined=>{
 const r=field(item,"FRAME_RIVET") as Rivet|undefined;
 return r?.verified&&r.source&&[r.threadMm,r.gripMaxMm,r.headThicknessMm,r.installedProjectionMm,r.holeDiameterMm,r.headDiameterMm].every(positive)&&
  Number.isFinite(r.gripMinMm)&&r.gripMinMm>=0&&r.gripMinMm<=r.gripMaxMm&&r.holeDiameterMm>r.threadMm&&r.headDiameterMm>r.holeDiameterMm?r:undefined;
};

/** Receiving metal thickness is independent of the clamped pump/stand thickness. */
export function selectChannelRivet(items:ComponentItem[],diameter:number,clamp:number,sheet:number,pocket?:Mounting["rivetHeadPocket"],accept?:(radius:number,depth:number)=>boolean,shapeOverride?:{flats:number;washerOuter:number}){
 const shape=shapes.rows.find(r=>r.d===diameter)??shapeOverride;
 if(!shape||!positive(clamp)||!positive(sheet))return null;
 const washers=items.filter(i=>i.catalogId==="метизы"&&numeric(field(i,"Диаметр резьбы, мм"))===diameter&&/^Шайба плоская .*DIN\s*125/i.test(name(i)));
 if(washers.length!==1)return null;
 const washer=washers[0],height=numeric(field(washer,"Ширина, мм"));if(!positive(height))return null;
 const candidates=items.flatMap(rivet=>{
  const r=channelRivetData(rivet);
  if(!r||r.threadMm!==diameter||sheet<r.gripMinMm||sheet>r.gripMaxMm)return [];
  const lift=pocket&&pocket.diameterMm>=r.headDiameterMm&&pocket.depthMm>=r.headThicknessMm?0:r.headThicknessMm;
  const minimum=clamp+height+lift+sheet+r.installedProjectionMm;
  return items.flatMap(bolt=>{
   if(bolt.catalogId!=="метизы"||numeric(field(bolt,"Диаметр резьбы, мм"))!==diameter||!/^Болт М\d+[хx×]\d+ DIN\s*933/i.test(name(bolt)))return [];
   const length=numeric(field(bolt,"Длина болта, мм")??field(bolt,"Длина, мм"));
   if(!positive(length)||length<minimum-.001||r.maxEngagementMm!=null&&length-clamp-height-lift>r.maxEngagementMm)return [];
   if(accept&&!accept(Math.max(shape.washerOuter/2,shape.flats/Math.sqrt(3),r.headDiameterMm/2),Math.max(length-clamp-height-lift,sheet+r.installedProjectionMm)))return [];
   return [{rivet,r,bolt,length,lift,minimum}];
  });
 }).sort((a,b)=>a.length-b.length||a.r.gripMaxMm-b.r.gripMaxMm||a.rivet.id.localeCompare(b.rivet.id)||a.bolt.id.localeCompare(b.bolt.id));
 const p=candidates[0];if(!p)return null;
 const hardware:Omit<FrameHardware,"centers">={version:1,diameter,length:p.length,clamp,sheet,washer:height,hole:p.r.holeDiameterMm,
  head:p.r.headThicknessMm,headDiameter:p.r.headDiameterMm,tail:p.r.installedProjectionMm,supportLift:p.lift,
  parts:{bolt:{id:p.bolt.id,name:name(p.bolt)},washer:{id:washer.id,name:name(washer)},rivet:{id:p.rivet.id,name:name(p.rivet)}}};
 return {hardware,bolt:p.bolt,rivet:p.rivet,washer,radius:Math.max(shape.washerOuter/2,shape.flats/Math.sqrt(3),p.r.headDiameterMm/2),
  source:`Гайка-заклёпка М${diameter}: толщина принимающей детали ${sheet} мм входит в диапазон ${p.r.gripMinMm}–${p.r.gripMaxMm} мм; отверстие Ø${p.r.holeDiameterMm} мм. Монтажная высота ${clamp} мм, шайба ${height} мм, подъём на буртик ${p.lift} мм; болт не короче ${p.minimum.toFixed(2)} мм, выбран ${p.length} мм. ${p.r.source}`};
}
const nut8Source="DIN 934 M8, высота 6,5 мм: https://eshop.wuerth.com.mt/hexagon-nut-12";
const nut10Source="DIN 934 M10, высота 8 мм: https://eshop.wuerth.de/Hexagon-nut-DIN-934-steel-I6I-I8I-zinc-plated-blue-passivated-A2K-NUT-HEX-DIN934-I8I-WS17-A2K-M10/031710.sku/en/US/EUR/";
/** Two flat washers, one nut, and the existing project rule of 5 mm thread reserve. */
export function selectChannelBolting(items:ComponentItem[],diameter:number,clamp:number,sheet:number,options?:{washerOuterMm?:number;holeMm:number}){
 const shape=shapes.rows.find(r=>r.d===diameter)??(options&&diameter===6?{flats:10,washerOuter:12}:undefined);
 if(!shape||!positive(clamp)||!positive(sheet))return null;
 const candidates=items.filter(i=>i.catalogId==="метизы"&&numeric(field(i,"Диаметр резьбы, мм"))===diameter);
 const nuts=candidates.filter(i=>/^Гайка М\d+ DIN\s*934/i.test(name(i))),washers=candidates.filter(i=>(options?.washerOuterMm?/^Шайба .*DIN\s*9021/i:/^Шайба плоская .*DIN\s*125/i).test(name(i)));
 if(nuts.length!==1||washers.length!==1)return null;
 const nut=nuts[0],washer=washers[0],nutHeight=numeric(field(nut,"Ширина, мм"))??(diameter===8?6.5:diameter===10?8:null),washerHeight=numeric(field(washer,"Ширина, мм"));
 if(!positive(nutHeight)||!positive(washerHeight))return null;
 const minimum=clamp+sheet+2*washerHeight+nutHeight+5;
 const bolts=candidates.flatMap(item=>{
  if(!/^Болт М\d+[хx×]\d+ DIN\s*933/i.test(name(item)))return [];
  const length=numeric(field(item,"Длина болта, мм")??field(item,"Длина, мм"));
  return positive(length)&&length>=minimum?[{item,length}]:[];
 }).sort((a,b)=>a.length-b.length||a.item.id.localeCompare(b.item.id));
 const bolt=bolts[0];if(!bolt)return null;
 const source=`Сквозное крепление: пакет ${clamp}+${sheet} мм, 2 шайбы по ${washerHeight} мм, гайка ${nutHeight} мм, запас резьбы 5 мм; минимум ${minimum.toFixed(2)} мм, выбран болт ${bolt.length} мм. ${!field(nut,"Ширина, мм")?(diameter===8?nut8Source:diameter===10?nut10Source:""):"Размеры гайки и шайб из каталога."}`;
 const hardware:Omit<FrameHardware,"centers">={version:1,joint:"through",diameter,length:bolt.length,clamp,sheet,washer:washerHeight,nut:nutHeight,hole:options?.holeMm??diameter+2,head:0,headDiameter:Math.max((options?.washerOuterMm??shape.washerOuter),2*shape.flats/Math.sqrt(3)),tail:nutHeight+washerHeight+5,
  ...(options?.washerOuterMm?{washerOuterMm:options.washerOuterMm}:{}),parts:{bolt:{id:bolt.item.id,name:name(bolt.item)},nut:{id:nut.id,name:name(nut)},washer:{id:washer.id,name:name(washer)}}};
 return {hardware,bolt:bolt.item,nut,washer,source,radius:Math.max((options?.washerOuterMm??shape.washerOuter)/2,shape.flats/Math.sqrt(3))};
}

/** Try every priced length before reporting the unpriced minimum-length kit. */
export function pricedCabinetBolting(items:ComponentItem[],diameter:number,clamp:number,sheet:number,options?:{washerOuterMm?:number;holeMm:number}){
 const priced=(item:ComponentItem)=>(componentPrice(item)??0)>0;
 const kit=selectChannelBolting(items.filter(priced),diameter,clamp,sheet,options);
 if(kit)return {kit};
 const possible=selectChannelBolting(items,diameter,clamp,sheet,options);
 const unpriced=possible&&[possible.bolt,possible.nut,possible.washer].filter(i=>!priced(i)).map(name);
 const issue=unpriced?.length?`Для резервного крепления ШУ отсутствуют подтверждённые цены: ${unpriced.join(", ")}`:
  `Для резервного крепления ШУ нет полного комплекта М${diameter} с подходящими размерами и подтверждёнными ценами`;
 return {kit:null,issue};
}
