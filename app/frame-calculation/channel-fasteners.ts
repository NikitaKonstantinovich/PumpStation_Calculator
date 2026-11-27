import shapes from "../../data/fastener-shapes.json";
import { cabinetStandByHash } from "./cabinet-mountings";
import profileBolt from "../../data/channel-profile-bolt.json";
import pumpBolt from "../../data/channel-pump-bolt.json";
import standardM18 from "../../data/channel-inline-m18.json";
import frameFasteners from "../../data/frame-fasteners-import.json";
import { cdmM12Bolts } from "../flange-hardware";
import type { ComponentItem } from "../component-database-types";
import type { FrameWork } from "./project";
import type { Part } from "./types";
import { positive } from "./types";
import { componentField as field,componentMass,componentPrice } from "./components";
import type { ChannelHardwareGroup,ChannelPumpMount } from "./channel-types";
import { channelRivetData, pricedCabinetBolting, selectChannelRivet, selectChannelBolting } from "./channel-rivets";
import { cabinetDirection } from "./cabinet-pose";
import { smartCabinetJoints } from "./smart-cabinet-hardware";

const name=(item:ComponentItem)=>String(field(item,"Наименование")??field(item,"Название")??"");
const cabinetM8=frameFasteners.items.find(i=>i.id==="frame-hardware-rivkle-23301080030")!;

/** Older catalogues contain the approved BRALO M8 price but no RIVKLE dimensions. */
function nativeCabinetItems(items:ComponentItem[]):ComponentItem[]{
 const recorded=items.find(i=>i.id===cabinetM8.id||/\bRIVKLE\s+23301080030\b/i.test(name(i)));
 if((recorded&&field(recorded,"FRAME_RIVET")!==undefined)||(!recorded&&items.some(i=>channelRivetData(i)?.threadMm===8)))return items;
 const workbook=items.find(i=>i.id==="метизы-004-r0121"&&i.catalogId==="метизы"&&/закл[её]пка резьбовая [мm]8$/i.test(name(i)));
 const pinned=recorded&&componentPrice(recorded)!==null?recorded:workbook&&componentPrice(workbook)!==null?workbook:undefined;
 const rate=componentPrice(pinned)??componentPrice(cabinetM8);
 const priceSource=pinned===workbook&&pinned?`Каталог проекта ${pinned.id}: цена BRALO М8 той же резьбы; правило из импорта Метизы!H121.`:
    pinned?`Цена каталога проекта ${pinned.id}`:field(cabinetM8,"Источник цены");
 const entry:ComponentItem={...cabinetM8,...recorded,
    fields:[...(recorded?.fields??[]),...cabinetM8.fields.filter(f=>!recorded?.fields.some(s=>s.column===f.column)&&f.column!=="Источник цены"&&(!pinned||f.column!=="FRAME_PRICE_SOURCE")),
       ...(!field(recorded,"Источник цены")?[{column:"Источник цены",headerPath:["Источник цены"],value:priceSource}]:[])],
    prices:recorded&&componentPrice(recorded)!==null?recorded.prices:rate!==null?[{label:"Цена, руб./шт.",currency:"RUB",amount:rate}]:[]};
 return [...items.filter(i=>i!==recorded),entry];
}
/** Reserve the real washer/nut envelope before frame extents are rounded. */
export function channelFastenerRadius(diameter:number|undefined,items:ComponentItem[]=[]):number|undefined{
 const shape=shapes.rows.find(r=>r.d===diameter);
 return shape?Math.max(shape.washerOuter/2,shape.flats/Math.sqrt(3),...items.flatMap(i=>{const r=channelRivetData(i);return r&&r.threadMm===diameter?[r.headDiameterMm/2]:[];})):undefined;
}
export { selectChannelBolting } from "./channel-rivets";

export function channelFasteners(state:FrameWork):{groups:ChannelHardwareGroup[];parts:Part[]}{
 const g=state.result.channel!.geometry!,groups:ChannelHardwareGroup[]=[],parts=new Map<string,Part>();
 const issue=(owner:string,message:string)=>{
  const problem={code:`channel-fastener-${owner}`,message,blocking:true};
  state.result.issues.push(problem);state.result.channel!.issues.push(problem);
  parts.set(`missing-${owner}`,{id:`frame/hardware-missing-${owner}`,name:message,role:"frame-fastener",quantity:1,unit:"компл.",unitMassKg:null,unitPriceRub:null,specified:false,source:message});
 };
 const add=(id:string,label:string,owner:string,points:[number,number,number][],rotation:[number,number,number],d:number,clamp:number,sheet:number,source:string,footprintOwner?:string,joint?:"through",preset?:ReturnType<typeof smartCabinetJoints>["cabinet"|"stand"])=>{
  if(!points.length){issue(owner,`${label}: нет монтажных отверстий`);return;}
  const cabinetBodyJoint=owner.startsWith("profile-")||owner.startsWith("stand-")&&!g.cabinetAdapter;
  const catalog=cabinetBodyJoint&&preset===undefined&&d===8?nativeCabinetItems(state.components):state.components;
  const cdmFoot=joint==="through" && d===12 && g.pumps.some(p=>p.id===owner && p.equipmentId?.startsWith("CNP:CDM:"));
  const items=cdmFoot?[...catalog,...cdmM12Bolts.filter(b=>!catalog.some(i=>i.id===b.id))]:
   owner.startsWith("profile-")&&!catalog.some(i=>i.id===profileBolt.id)?[...catalog,profileBolt]:catalog;
  const holes=footprintOwner?g.holes.filter(h=>h.owner===footprintOwner):[];
  const fits=(r:number,depth:number)=>!footprintOwner||depth<=g.heightMm-g.profile.flange&&holes.every(h=>{
   const m=g.members.find(m=>m.id===h.memberId);if(!m)return false;
   const cross=m.axis==="x"?h.y:h.x,along=m.axis==="x"?h.x:h.y,offset=m.opening===1?cross-m.cross:m.cross+g.profile.width-cross;
   return offset-r>=g.profile.web+g.profile.rootRadius-.001&&offset+r<=g.profile.width-g.profile.toeRadius+.001&&along-r>=m.start-.001&&along+r<=m.end+.001;
  });
  const referenceBolt=d===8?profileBolt:d===10?pumpBolt:undefined;
  const nativeDirect=cabinetBodyJoint&&preset===undefined&&d===8&&!g.cabinetAdapter;
  const fitsNativeSeat=(r:NonNullable<ReturnType<typeof channelRivetData>>)=>!nativeDirect||Math.abs(r.holeDiameterMm-11)<.001&&r.headDiameterMm<=24;
  const rivetItems=nativeDirect?items.filter(i=>{const r=channelRivetData(i);return !r||fitsNativeSeat(r);}):items;
  let selected=preset===undefined?(joint==="through"?null:selectChannelRivet(rivetItems,d,clamp,sheet,undefined,fits)):preset;
  if(!selected&&preset===undefined&&cabinetBodyJoint){
   const rivets=items.map(channelRivetData).filter(r=>r?.threadMm===d);
   const incompatible=rivets.length>0&&rivets.every(r=>r&&(sheet<r.gripMinMm||sheet>r.gripMaxMm||!fitsNativeSeat(r)));
   const a=g.cabinetAdapter,c=g.cabinet;
   const posts=c?.data.nativeParts?.filter(p=>p.role.startsWith("stand-"))??[];
   // All six reviewed ordinary posts have an open, 3 mm wall, Ø11 bores and
   // a clear, flat 12 mm radius behind each axis. Profiles span those posts.
   const knownPosts=posts.length===2&&posts.every(p=>cabinetStandByHash(p.hash)&&p.rotation.join(",")==="0,180,0");
   const radius=12;
   const clear=!!c&&d===8&&knownPosts&&(!a||a.cabinetColumnsMm.every(x=>Math.abs(x-c.x)<=a.widthMm/2-radius&&posts.every(p=>{
    const offset=c.x-p.position[2];return x+radius<=offset+p.bounds[2]||x-radius>=offset+p.bounds[5];
   })));
   if(!incompatible||!clear){
    issue(owner,`${label}: ${incompatible?"не подтверждены опора шайбы и доступ к обычной гайке с обратной стороны":"не подтверждён подходящий комплект гайки-заклёпки"}`);return;
   }
   const fallback=pricedCabinetBolting(items,d,clamp,sheet,{holeMm:11});
   if(!fallback.kit){issue(owner,label+": "+fallback.issue);return;}
   selected=fallback.kit;
  }else if(!selected&&preset===undefined)selected=selectChannelBolting(items,d,clamp,sheet)??
   (joint==="through"&&referenceBolt?selectChannelBolting([...items,referenceBolt],d,clamp,sheet):null)??
   (joint==="through"&&d===18?selectChannelBolting(standardM18,d,clamp,sheet):null);
  if(!selected&&cabinetBodyJoint&&g.cabinet?.data.cabinetMount?.cabinetFasteningIssue){issue(owner,label+": "+g.cabinet.data.cabinetMount.cabinetFasteningIssue);return;}
  if(!selected){issue(owner,`${label}: не определены размеры пакета или подходящий ${joint==="through"?"сквозной ":""}каталожный крепёж М${d}`);return;}
  if(selected.bolt.id===referenceBolt?.id)source+=`; ${field(referenceBolt,"Источник")}`;
  if("nut" in selected&&selected.bolt.id.startsWith("frame-standard-m18-")){
   source+="; "+[selected.bolt,selected.nut,selected.washer].map(item=>field(item,"Источник")).join("; ");
  }
  if(footprintOwner&&(holes.length!==points.length||holes.some(h=>!h.valid||h.diameterMm===null||h.diameterMm<d))){issue(owner,`${label}: отверстия крепления не подтверждены`);return;}
  if(holes.some(h=>{
   const m=g.members.find(m=>m.id===h.memberId)!;const cross=m.axis==="x"?h.y:h.x,along=m.axis==="x"?h.x:h.y,offset=m.opening===1?cross-m.cross:m.cross+g.profile.width-cross,r=selected.radius;
   return offset-r<g.profile.web+g.profile.rootRadius-.001||offset+r>g.profile.width-g.profile.toeRadius+.001||along-r<m.start-.001||along+r>m.end+.001;
  })){issue(owner,`${label}: шайба или гайка не помещается на плоской части полки швеллера`);return;}
  const lift=selected.hardware.supportLift??selected.hardware.head;
  if(footprintOwner&&Math.max(selected.hardware.length-clamp-selected.hardware.washer-lift,sheet+selected.hardware.tail)>g.heightMm-g.profile.flange){issue(owner,`${label}: крепёж упирается в нижнюю полку швеллера`);return;}
  for(const h of holes){h.clearanceMm=selected.radius;h.diameterMm=selected.hardware.hole;}
  const p=points[0],centers=points.map(q=>rotation[2]===90?[0,-(q[0]-p[0]),q[2]-p[2]] as [number,number,number]:[0,q[1]-p[1],(rotation[1]===180?-1:1)*(q[2]-p[2])] as [number,number,number]);
  groups.push({id,name:label,owner,position:p,rotation,hardware:{...selected.hardware,centers},source:`${source}; ${selected.source}`});
  const kit="rivet" in selected?[[selected.bolt,1],[selected.rivet,1],[selected.washer,1]] as const:[[selected.bolt,1],[selected.nut,1],[selected.washer,2]] as const;
  for(const [item,multiplier]of kit){
   const existing=parts.get(item.id);if(existing){existing.quantity+=points.length*multiplier;continue;}
   parts.set(item.id,{id:`frame/hardware/${item.id}`,role:"frame-fastener",name:name(item),componentId:item.id,quantity:points.length*multiplier,unit:"шт.",unitMassKg:componentMass(item),unitPriceRub:componentPrice(item),specified:true,source:`${source}; ${selected.source}; цена каталога ${item.id}; ${field(item,"Источник цены")??""}`});
  }
 };
 for(const p of g.pumps){
  const input=state.pumps.find(v=>v.id===p.equipmentId),catalog=state.work.resources.pumps?.find(v=>v.id===p.equipmentId);
  const mount=state.channelInputs?.pumpMountings?.[p.equipmentId??""]?.mounting??(catalog?.mounting?.frameChannelV1 as ChannelPumpMount|undefined)?.mounting??input?.mounting;
  const label=`Крепление ${input?.name??p.id}`;
  if(!mount?.verified){issue(p.id,`${label}: монтажная сетка не подтверждена`);continue;}
  const diameter=mount.boltDiameterMm,clamp=mount.clampHeightMm??mount.footThicknessMm;
  if(!positive(diameter)){issue(p.id,`${label}: ${positive(clamp)?'нет диаметра болта':'не определены диаметр болта и высота зажима'}`);continue;}
  if(!positive(clamp)){
   issue(p.id,`${label}: М${diameter}, ${mount.foundationPlate?`плита ${mount.foundationPlate.type}, `:''}нужна высота зажима от рамы до площадки шайбы`);
   continue;
  }
  add(`frame-hardware-${p.id}`,`Крепление насоса · ${input?.name}`,p.id,g.holes.filter(h=>h.owner===p.id).map(h=>[h.y,g.heightMm,-h.x]),[0,0,90],diameter,clamp,g.profile.flange,mount.fastenerSource??mount.source,p.id,"through");
 }
 if(g.tank){
  const mount=g.tank.mounting;
  add("frame-hardware-tank","Крепление мембранного бака к раме","tank",g.holes.filter(h=>h.owner==="tank").map(h=>[h.y,g.heightMm,-h.x]),[0,0,90],mount.boltDiameterMm??NaN,mount.clampHeightMm??mount.footThicknessMm??NaN,g.profile.flange,mount.source,"tank",g.arrangement==="vertical"?"through":undefined);
 }
 const cabinet=g.cabinet;
 if(cabinet){
  const direction=cabinetDirection(cabinet),turn=direction===-1?180:0;
  const mount=cabinet.data.mounting;
  const clamp=cabinet.data.cabinetClampMm??1;
  const smart=cabinet.data.cabinetMount,joints=smart?smartCabinetJoints(smart,state.components):undefined;
  add("frame-hardware-stand-bases","Крепление стоек шкафа к раме","cabinet",g.holes.filter(h=>h.owner==="cabinet").map(h=>[h.y,g.heightMm,-h.x]),[0,0,90],mount.boltDiameterMm??NaN,mount.clampHeightMm??mount.footThicknessMm??NaN,g.profile.flange,mount.source,"cabinet",g.arrangement==="vertical"?"through":undefined);
  const pending=cabinet.data.envelopeCenterHeightMm!==undefined||cabinet.data.smartStands&&!smart;
  if(pending)issue("cabinet-body","Крепление корпуса ШУ к стойкам требует точной монтажной схемы");
  for(const native of cabinet.data.nativeParts??[]){
   if(!native.role.startsWith("stand-")||pending)continue;
   const asset=cabinetStandByHash(native.hash);
   if(!asset||native.rotation.join(',')!=='0,180,0'){issue(native.role,"Крепление шкафа: нет проверенной монтажной схемы стойки");continue;}
   if(smart && joints){
    const column=smart.standColumnsMm[native.role==="stand-left"?0:1],profiles=smart.mode==="profiles";
    const points=smart.levelsMm.map(y=>[cabinet.y+direction*(native.position[0]-asset.cabinetPoints[0][0]),g.heightMm+y,-cabinet.x-direction*column] as [number,number,number]);
    add(`frame-hardware-cabinet-${native.role}`,profiles?"Крепление С-профиля к стойке":"Крепление шкафа к стойке",native.role,points,[0,turn,0],profiles?8:6,profiles?2:clamp,3,smart.source,undefined,profiles?"through":undefined,profiles?joints.stand:joints.cabinet);
    continue;
   }
   const points=asset.cabinetPoints.map(p=>[cabinet.y+direction*(native.position[0]-p[0]),g.heightMm+native.position[1]+p[1],-cabinet.x+direction*(native.position[2]-p[2])] as [number,number,number]);
   add(`frame-hardware-cabinet-${native.role}`,g.cabinetAdapter?"Крепление С-профиля к стойке":"Крепление шкафа к стойке",native.role,points,[0,turn,0],8,g.cabinetAdapter?2:clamp,3,`CAD ${native.source}: стенка стойки 3 мм; ${g.cabinetAdapter?"стенка С-профиля 2 мм":"пакет корпуса "+clamp+" мм"}.`);
  }
  if(g.cabinetAdapter)for(const [i,y]of g.cabinetAdapter.levelsMm.entries())add(`frame-hardware-cabinet-profile-${i}`,"Крепление шкафа к С-профилю",`profile-${i}`,g.cabinetAdapter.cabinetColumnsMm.map(x=>[cabinet.y+direction*2,g.heightMm+y,smart?-cabinet.x-direction*(x-cabinet.x):-x]),[0,turn,0],smart?6:8,18+clamp,2,`С-профиль 20×40×2; пакет до стенки профиля ${18+clamp} мм.`,undefined,undefined,joints?.cabinet);
 }
 // Mounting coordinates of each kit stay on the receiving metal surface.
 // Raising the stands also raises the cabinet and its mounting kits.
 const standLift=groups.find(g=>g.owner==="cabinet")?.hardware.head??0;
 const liftOf=(owner:string)=>{const h=groups.find(g=>g.owner===owner)?.hardware;return h?(h.supportLift??h.head):0;};
 const wallLift=Math.max(liftOf("stand-left"),liftOf("stand-right"));
 for(const group of groups){
  if(group.owner.startsWith("stand-"))group.position[1]+=standLift;
  if(group.owner.startsWith("profile-")){group.position[0]+=(cabinet?cabinetDirection(cabinet):1)*wallLift;group.position[1]+=standLift;}
 }
 state.result.channel!.drilledMassKg=g.holes.every(h=>h.valid&&positive(h.diameterMm))?state.result.channel!.stockMassKg!-g.holes.reduce((sum,h)=>sum+Math.PI*(h.diameterMm!/2)**2*g.profile.flange*7.85e-6,0):null;
 return {groups,parts:[...parts.values()]};
}
