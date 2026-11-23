import { cabinetBodyForWidth, cabinetStandPair } from "./cabinet-mountings";
import type { ChannelCabinet, ChannelNativePart } from "./channel-types";

/** Native left/right stands exchange positions. Align their cabinet holes first;
 * derive the foot grid from that placement instead of forcing the previous grid. */
export function channelCabinetForWidth(equipmentId:string|undefined,width:600|800,heightMm?:number):ChannelCabinet {
 const cabinet=cabinetBodyForWidth(width,heightMm),nativeParts:ChannelNativePart[]=[],holes=[];
 const height=width===800?1800:1500,footX:number[]=[];let centerY=0;
 const pair=cabinetStandPair(width,cabinet.heightMm);
 const cabinetPoints=(cabinet.native??cabinet.reference).mountingPoints;
 const source=`Корпус ${cabinet.heightMm}×${width} мм (В×Ш). Исходные CAD стоек ${height}×400. Стойки переставлены: правая слева, левая справа. `+
  (cabinet.native?"Крепления корпуса совмещены с CAD.":"Габаритный корпус. Глубина принята по шкафу той же ширины, крепление корпуса уточняется.")+" Дверца от насосов.";
 for(const [side,assetSide] of [["left","right"],["right","left"]] as const){
  const a=pair[assetSide==="left"?0:1];
  const cabinetColumn=(side==="left"?Math.min:Math.max)(...cabinetPoints.map(p=>p[0]));
  const z=cabinetColumn-a.cabinetPoints[0][2];
  centerY=a.cabinetPoints.reduce((sum,p)=>sum+p[1],0)/a.cabinetPoints.length+6;
  nativeParts.push({id:a.componentId,equipmentId:a.componentId,name:`Стойка шкафа ${assetSide==="left"?"левая":"правая"} ${height}×400`,role:`stand-${side}`,source:a.source,hash:a.sourceHash,meshUrl:a.meshUrl,bounds:a.bounds as ChannelNativePart["bounds"],position:[-6,6,-z],rotation:[0,180,0]});
  footX.push(a.bounds[2]+z,a.bounds[5]+z);
  for(const p of a.mountingPoints)holes.push({id:`${side}-${holes.length}`,owner:"cabinet",x:p[2]+z,y:-p[0]-6,diameterMm:9});
 }
 if(cabinet.native)nativeParts.push({id:equipmentId??"station-control-cabinet",equipmentId,name:`Шкаф управления — корпус ${cabinet.heightMm}×${width}`,role:"cabinet",source:cabinet.native.source,hash:cabinet.native.sourceHash,meshUrl:cabinet.native.meshUrl,bounds:cabinet.bounds,position:[0,centerY,0],rotation:[0,90,0]});
 const minX=Math.min(...footX),maxX=Math.max(...footX);
 return {equipmentId,source,verified:true,widthMm:width,heightMm:cabinet.heightMm,depthMm:cabinet.depthMm,doorDirection:"rear",
  ...(!cabinet.native?{envelopeCenterHeightMm:centerY}:{cabinetClampMm:cabinet.native.mountingStackMm??1}),
  mounting:{verified:true,source,bounds:{minX,maxX,minY:-404,maxY:0},holes,footThicknessMm:6,boltDiameterMm:8},
  bodyBounds:{minX:cabinet.bounds[0],maxX:cabinet.bounds[3],minY:cabinet.bounds[2],maxY:cabinet.bounds[5]},
  // Upright native X envelope above the foot/gusset: -6…40 mm;
  // placement +6 and a half-turn give -46…0 mm in frame depth.
  uprightBounds:{minX,maxX,minY:-46,maxY:0},nativeParts};
}
