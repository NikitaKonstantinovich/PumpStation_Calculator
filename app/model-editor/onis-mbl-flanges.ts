import registry from "../../data/onis-mbl-dwg-mounts.json";
import type { FlangeMount } from "./fastener-types";
import type { Port, Vec3 } from "./model";

type Side = "inlet" | "outlet";
const models = Object.values(registry.models);
const byHash = new Map(models.map(({profile}) => [profile.sourceHash,profile]));
const byId = new Map(models.map(({profile}) => [profile.pumpId,profile]));

// These are the bores actually built into the drawing-based STEP, in its native coordinates.
export function mblFlangeMount(hash:string,port:Port):FlangeMount|undefined {
  const profile=byHash.get(hash);
  if(!profile || port.id!=="inlet" && port.id!=="outlet")return;
  const datum=profile.ports.find(p=>p.id===port.id),d=profile.drilling[port.id];
  if(!datum || !port.axis || datum.axis.some((v,i)=>Math.abs(v-port.axis![i])>.001 || Math.abs(datum.point[i]-port.point[i])>.01)
    || port.dn && port.dn!==d.dn || port.pn && port.pn!==d.pn || port.connection && port.connection!=="flanged")return;
  // The generator extrudes the inlet from the front face and the outlet from the back.
  const towardPort=d.axis.reduce((sum,v,i)=>sum+v*datum.axis[i],0)>0;
  const front=(p:number[])=>p.map((v,i)=>v+(towardPort?d.axis[i]*d.thicknessMm:0)) as Vec3;
  return {axis:datum.axis as Vec3,face:front(d.point),holes:d.centers.map(front),holeDiameter:d.holeDiameterMm,
    thickness:d.thicknessMm,holeKind:"through",source:`Компоновочный STEP ONIS MBL по DWG, SHA-256 ${hash}. Сверловка DN${d.dn} PN${d.pn}, ряд ${d.row}, принята для этой модели. ${d.holes} отв. Ø${d.holeDiameterMm} на Ø${d.boltCircleMm} мм.`};
}

export function mblPumpDrilling(id:string,side:Side) {
  const profile=byId.get(id),port=profile?.ports.find(p=>p.id===side);
  if(!profile||!port)return;
  const mount=mblFlangeMount(profile.sourceHash,{id:side,point:port.point as Vec3,axis:port.axis as Vec3});
  if(mount)return {holes:mount.holes.length,circle:profile.drilling[side].boltCircleMm,diameter:mount.holeDiameter,source:mount.source};
}
