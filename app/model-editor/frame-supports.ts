import type { Assembly, Component, Vec3, Bounds } from "./model";
import type { ProjectConfig, SpecEntity } from "../project-config";
import { FRAME_SUPPORT_REVISION, type SupportHardware } from "../frame-calculation/supports";
import { composeValvePose } from "./valve-controls";
import { bentFrameFootSeat } from "../frame-calculation/bent-foot-seats";

export type SupportFittings=SupportHardware&{bodyHeightMm:number;sheetMm:number};
export function parseSupportFittings(raw:unknown):SupportFittings|undefined{
 if(!raw||typeof raw!=="object")return;
 const v=raw as SupportFittings;
 if(v.version!==1||![8,10,16].includes(v.diameter)||![v.nut,v.washer,v.spring,v.springInner,v.springOuter,v.flats,v.washerInner,v.washerOuter,v.bodyHeightMm,v.sheetMm].every(n=>typeof n==="number"&&Number.isFinite(n)&&n>0&&n<500)||v.springInner>=v.springOuter||v.washerInner>=v.washerOuter)return;
 if(!v.parts||["washer","spring","nut"].some(k=>{const p=v.parts[k as keyof typeof v.parts];return !p||typeof p.name!=="string"||p.name.length>1000||p.id!==undefined&&(typeof p.id!=="string"||p.id.length>240);}))return;
 return structuredClone(v);
}
export function supportFittingPieces(b:SupportFittings){
 return ([1,-1] as const).flatMap(side=>{
  const base=side===1?b.bodyHeightMm/2+b.sheetMm:-b.bodyHeightMm/2;
  return (["washer","spring","nut"] as const).map((kind,i)=>({
   id:`${side===1?"upper":"lower"}-${kind}`,part:b.parts[kind],position:[0,base+side*([0,b.washer,b.washer+b.spring][i]),0] as Vec3,rotation:[0,0,side*90] as Vec3,
   geometry:kind==="nut"?{kind:"hex",lengthMm:b.nut,flatsMm:b.flats,innerMm:b.diameter,hardware:"nut",nominalMm:b.diameter}:
    {kind:"tube",lengthMm:kind==="spring"?b.spring:b.washer,outerMm:kind==="spring"?b.springOuter:b.washerOuter,innerMm:kind==="spring"?b.springInner:b.washerInner,hardware:kind==="spring"?"spring-washer":"washer",nominalMm:b.diameter},
  }));
 });
}
export function addFrameSupports(assembly:Assembly,project:ProjectConfig):Assembly{
 const calculation=(project.entities["station-spec"] as SpecEntity).frameCalculation,s=calculation?.vibrationSupports,layout=calculation?.layout;
 const frame=assembly.components.find(c=>c.id==="frame"),cad=s?.cad;
 if(!frame||!s||!cad||!layout?.supports||layout.supports.length!==s.count||!s.support.heightMm||!frame.bounds||calculation.issues.some(i=>i.code==="manual-frame"))return assembly;
 const channel=frame.channelFrame,sheet=channel?.profile.flange??calculation.variant?.thicknessMm;
 if(!sheet)return assembly;
 const foot=calculation.variant?bentFrameFootSeat(calculation.variant):null;
 if(!channel&&!foot)return assembly;
 const bearing=channel?0:foot!.bottom,bodyHeight=s.support.heightMm;
 const fittings:SupportFittings={...s.hardware,bodyHeightMm:bodyHeight,sheetMm:sheet},r=Math.max(s.hardware.washerOuter/2,s.hardware.flats/Math.sqrt(3));
 const parts:Component[]=[];
 for(const [i,p]of layout.supports.entries()){
  const position:Vec3=[p.y,bearing-bodyHeight/2,channel?-p.x:layout.lengthMm!/2-p.x];
  const make=(suffix:string,name:string,role:"support"|"hardware",bounds:Bounds):Component=>{
   const mount={version:1 as const,parentId:frame.id,role,revision:FRAME_SUPPORT_REVISION,position,rotation:[0,0,0] as Vec3};
   return {id:`frame-vibration-${i}${suffix}`,name,kind:"equipment",sourceKey:`frame-vibration-${i}${suffix}`,sourceNote:s.support.source,...composeValvePose(frame,mount),frameMount:mount,hidden:false,locked:false,opacity:1,bounds,ports:[],parameters:{length:bounds[3]-bounds[0],width:bounds[4]-bounds[1],height:bounds[5]-bounds[2],diameter:0,routeOffset:0}};
  };
  const body=make("",s.support.name,"support",cad.bounds);body.equipmentId=s.support.id;body.cadSource={path:cad.source,hash:cad.sourceHash};body.meshUrl=cad.meshUrl;
  body.sourceNote+=` Нагрузка ${s.loadPerSupportKg.toFixed(3)} кг/опору, допускается ${s.support.capacityKg} кг.`;
  const stack=s.hardware.washer+s.hardware.spring+s.hardware.nut;
  const kit=make("-hardware",`Крепёж виброопоры ${i+1} · 2 комплекта М${s.support.threadMm}`,"hardware",[-r,-bodyHeight/2-stack,-r,r,bodyHeight/2+sheet+stack,r]);
  kit.supportFittings=structuredClone(fittings);kit.sourceNote="На каждой стороне опоры: шайба, гровер, гайка. Гровер показан сжатым кольцом без разреза; резьба номинальная. Геометрия пола не задана.";
  parts.push(body,kit);
 }
 const ids=new Set(parts.map(p=>p.equipmentId).filter(Boolean));
 return {...assembly,components:[...assembly.components.filter(c=>!c.id.startsWith("frame-vibration-")&&!(c.id.startsWith("spec-")&&ids.has(c.equipmentId))),...parts]};
}
