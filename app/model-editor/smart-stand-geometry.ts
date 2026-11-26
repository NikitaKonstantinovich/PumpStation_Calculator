import stands from "../../data/smart-cabinet-stand-models.json";
import type { SmartCabinetMount } from "../frame-calculation/smart-cabinet";
import type { Component, Vec3 } from "./model";

export const smartStandAssets = stands.assets;
export type SmartStandAsset = typeof stands.assets.left;
export function smartStandByHash(hash:unknown) {
  if(hash===smartStandAssets.left.sourceHash)return smartStandAssets.left;
  if(hash===smartStandAssets.right.sourceHash)return smartStandAssets.right;
}

/** Native stand X is normal to the panel, Y is height; bend limits are in native Z. */
export function applySmartStandMount(c:Component, asset:SmartStandAsset, side:"left"|"right",
  plan:SmartCabinetMount|undefined, nativeZ:(columnMm:number)=>number):Vec3[] {
  const holes=plan?.newHoles.filter(h=>h.side===side)??[];
  // A through-bolt may sit off-centre in a larger factory hole. Keep its
  // mounting axis on the calculated grid and leave that factory bore intact.
  const points=plan?plan.levelsMm.map(height=>[0,height,nativeZ(plan.standColumnsMm[side==="left"?0:1])] as Vec3)
    :asset.cabinetPoints.map(p=>[...p] as Vec3);
  c.ports=[...asset.mountingPoints.map((p,i)=>({id:"base-"+i,point:[...p] as Vec3,axis:[0,-1,0] as Vec3})),
    ...points.map((point,i)=>({id:"cabinet-"+i,point,axis:[-1,0,0] as Vec3}))];
  if(holes.length)c.frameDrilling={version:1,normal:"-x",top:0,thickness:asset.sheetMm,
    holes:holes.map((h,i)=>({id:"smart-"+side+"-"+i,owner:c.id,point:[0,h.heightMm,nativeZ(h.columnMm)],diameter:h.diameterMm}))};
  return points;
}

