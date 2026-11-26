import { cabinetBodyForWidth, cabinetStandByHash } from "./cabinet-mountings";
import type { ChannelCabinet, ChannelGeometry } from "./channel-types";
import { smartCabinetMount, SMART_STAND_MIN_SPAN } from "./smart-cabinet";

/** Preserve native stand feet; adapt only the distance between the two stands. */
export function fitVerticalCabinet(input:ChannelCabinet,columns:[number,number]){
 if(input.smartStands && columns[1]-columns[0]<SMART_STAND_MIN_SPAN)throw new RangeError("Между осями креплений стоек ШУ SMART требуется минимум 560 мм");
 const data=structuredClone(input),old=[...new Set(data.mounting.holes.map(h=>h.x))].sort((a,b)=>a-b),x=(columns[0]+columns[1])/2;
 const moved=columns.map(v=>v-x),deltas=moved.map((v,i)=>v-old[i]);
 data.mounting.holes=data.mounting.holes.map(h=>({...h,x:h.x+deltas[Math.abs(h.x-old[0])<.01?0:1]}));
 data.mounting.bounds={...data.mounting.bounds,minX:moved[0]-20,maxX:moved[1]+20};
 if(data.uprightBounds)data.uprightBounds={...data.uprightBounds,minX:moved[0]-20,maxX:moved[1]+20};
 for(const p of data.nativeParts??[])if(p.role.startsWith("stand-"))p.position[2]-=deltas[p.role==="stand-left"?0:1];
 const cabinet={x,y:0,data,side:"discharge" as const};
 let adapter:ChannelGeometry["cabinetAdapter"];
 if(data.smartStands){
  const body=data.nativeParts?.find(p=>p.role==="cabinet");
  const mount=data.cabinetMount=body?smartCabinetMount(data,columns[1]-columns[0],"channel"):undefined;
  if(mount && body){
   body.position[1]=mount.cabinetCenterHeightMm;
   if(mount.profileLengthMm){
    const offset=(mount.cabinetColumnsMm[0]+mount.cabinetColumnsMm[1])/2;
    body.position[0]+=20;
    body.position[2]-=offset;
    data.bodyBounds={minX:data.bodyBounds.minX+offset,maxX:data.bodyBounds.maxX+offset,minY:data.bodyBounds.minY+20,maxY:data.bodyBounds.maxY+20};
    adapter={widthMm:mount.profileLengthMm,levelsMm:mount.levelsMm,standColumnsMm:mount.standColumnsMm.map(v=>x+v),cabinetColumnsMm:mount.cabinetColumnsMm.map(v=>x+v)};
   }
  }
  return {cabinet,adapter};
 }
 if(Math.abs(columns[1]-columns[0]-(old[1]-old[0]))>.1){
  const native=data.nativeParts?.filter(p=>p.role.startsWith("stand-"))??[],body=data.nativeParts?.find(p=>p.role==="cabinet");
  const asset=data.widthMm===600||data.widthMm===800?cabinetBodyForWidth(data.widthMm,data.heightMm).native:undefined;
  if(native.length===2&&body&&asset){
   const points=native.map(p=>cabinetStandByHash(p.hash)?.cabinetPoints.map(q=>[p.position[0]-q[0],p.position[1]+q[1],-p.position[2]+q[2]]));
   if(!points[0]||!points[1])return {cabinet,adapter};
   body.position[0]+=20;
   data.bodyBounds={...data.bodyBounds,minY:data.bodyBounds.minY+20,maxY:data.bodyBounds.maxY+20};
   const standColumnsMm=[x+points[0][0][2],x+points[1][0][2]];
   const cabinetColumnsMm=[...new Set(asset.mountingPoints.map(p=>x+p[0]))].sort((a,b)=>a-b);
   const span=2*Math.max(...[...standColumnsMm,...cabinetColumnsMm].map(column=>Math.abs(column-x)+10));
   adapter={widthMm:Math.max(data.widthMm,Math.ceil(span/50)*50),levelsMm:points[0].map(q=>q[1]),standColumnsMm,cabinetColumnsMm};
   data.source+=" Расстояние между стойками по свободному промежутку насосов; шкаф закреплён через два горизонтальных С-профиля.";
  }
 }
 return {cabinet,adapter};
}
