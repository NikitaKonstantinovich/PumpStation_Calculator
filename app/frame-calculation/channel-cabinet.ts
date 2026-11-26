import { cabinetBodyForWidth, cabinetStandPair, cabinetStandWidth } from "./cabinet-mountings";
import type { ChannelCabinet, ChannelNativePart } from "./channel-types";
import { smartCabinetBody } from "../smart-cabinet-mounting";
import { smartStandPair, smartStandPitch, smartCabinetMount } from "./smart-cabinet";

/** Native left/right stands exchange positions. Align their cabinet holes first;
 * derive the foot grid from that placement instead of forcing the previous grid. */
export function channelCabinetForWidth(equipmentId:string|undefined,width:number,heightMm?:number,depthMm?:number,smart:boolean|"stands-only"=false):ChannelCabinet {
 const cabinet=cabinetBodyForWidth(width,heightMm,depthMm),nativeParts:ChannelNativePart[]=[],holes=[];
 const size={widthMm:width,heightMm:cabinet.heightMm,depthMm,...(smart==="stands-only"?{standsOnly:true as const}:{})};
 const spacing=smart?smartStandPitch(size,"channel"):0,plan=smart?smartCabinetMount(size,spacing,"channel"):undefined;
 const body=smart==="stands-only"?undefined:smart?smartCabinetBody(width,cabinet.heightMm,depthMm):cabinet.native;
 const bodyBounds=body?body.bounds as ChannelNativePart["bounds"]:cabinet.bounds;
 const standWidth=cabinetStandWidth(width),height=smart?1500:standWidth===800?1800:1500,footX:number[]=[],footY:number[]=[];let centerY=0;
 const pair=smart?smartStandPair:cabinetStandPair(standWidth,cabinet.heightMm);
 const cabinetPoints=(body??cabinet.reference).mountingPoints;
 const source=`Корпус ${cabinet.heightMm}×${width} мм (В×Ш). Стойки ${height}×${smart?"250 PSs2":"400"}. Стойки переставлены: правая слева, левая справа. `+
  (body?"Монтажная схема по CAD корпуса.":`Габаритный корпус. ${depthMm ? "Глубина по каталогу ШУ." : "Глубина по типовому корпусу."} Крепление корпуса уточняется.`)+" Дверца от насосов.";
 for(const [side,assetSide] of [["left","right"],["right","left"]] as const){
  const a=pair[assetSide==="left"?0:1];
  const cabinetColumn=(side==="left"?Math.min:Math.max)(...cabinetPoints.map(p=>p[0]));
  const z=smart?(side==="left"?-.5:.5)*spacing-a.mountingCenter[2]:cabinetColumn-a.cabinetPoints[0][2];
  const depth=a.cabinetPoints[0][0],base=-a.mountingCenter[1];
  centerY=plan?.cabinetCenterHeightMm??(a.cabinetPoints.reduce((sum,p)=>sum+p[1],0)/a.cabinetPoints.length+base);
  nativeParts.push({id:a.componentId,equipmentId:a.componentId,name:`Стойка шкафа ${assetSide==="left"?"левая":"правая"} ${height}×${smart?"250 WDs":"400"}`,role:`stand-${side}`,source:a.source,hash:a.sourceHash,meshUrl:a.meshUrl,bounds:a.bounds as ChannelNativePart["bounds"],position:[depth,base,-z],rotation:[0,180,0]});
  footX.push(a.bounds[2]+z,a.bounds[5]+z);
  footY.push(depth-a.bounds[3],depth-a.bounds[0]);
  for(const p of a.mountingPoints)holes.push({id:`${side}-${holes.length}`,owner:"cabinet",x:p[2]+z,y:depth-p[0],diameterMm:9});
 }
 if(body)nativeParts.push({id:equipmentId??"station-control-cabinet",equipmentId,name:`Шкаф управления — корпус ${cabinet.heightMm}×${width}`,role:"cabinet",source:body.source,hash:body.sourceHash,meshUrl:body.meshUrl,bounds:bodyBounds,position:[0,centerY,0],rotation:[0,90,0]});
 const minX=Math.min(...footX),maxX=Math.max(...footX);
 return {equipmentId,source,verified:true,widthMm:width,heightMm:cabinet.heightMm,depthMm:cabinet.depthMm,doorDirection:"rear",
  ...(!body?{envelopeCenterHeightMm:centerY}:{cabinetClampMm:body.mountingStackMm??1}),...(smart?{smartStands:true as const,cabinetMount:plan}:{}),
  mounting:{verified:true,source,bounds:{minX,maxX,minY:Math.min(...footY),maxY:Math.max(...footY)},holes,footThicknessMm:smart?3:6,boltDiameterMm:8},
  bodyBounds:{minX:bodyBounds[0],maxX:bodyBounds[3],minY:bodyBounds[2],maxY:bodyBounds[5]},
  // Upright native X envelope above the foot/gusset: -6…40 mm;
  // placement +6 and a half-turn give -46…0 mm in frame depth.
  uprightBounds:{minX,maxX,minY:smart?-40:-46,maxY:0},nativeParts};
}
