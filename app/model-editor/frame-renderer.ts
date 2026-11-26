import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { FrameDrilling } from "./frame-drilling";
import { insideSurface as inside, surfaceContours, type SurfacePoint as Point } from "./frame-surface-contours";

/** Drill each hole at its actual elevation, preserving native outlines,
 * rounded corners, bends and vertical surfaces of the deck and lower feet. */
export function drilledFrameGeometry(source:THREE.BufferGeometry,drilling:FrameDrilling):THREE.BufferGeometry {
 if(drilling.normal==="-x"){
  // A stand's cabinet face points towards -X in its native CAD coordinates.
  const horizontal=source.clone().rotateZ(-Math.PI/2);
  try {
   const holes=drilling.holes.map(h=>({...h,point:[h.point[1],-h.point[0],h.point[2]] as [number,number,number]}));
   return drilledFrameGeometry(horizontal,{version:1,top:-drilling.top,thickness:drilling.thickness,holes}).rotateZ(Math.PI/2);
  } finally { horizontal.dispose(); }
 }
 const raw=source.index?source.toNonIndexed():source.clone(),p=raw.getAttribute("position"),kept:number[]=[];
 const levels=[...new Set([drilling.top,...drilling.holes.map(h=>h.point[1])])].map(top=>({top,bottom:top-drilling.thickness,triangles:[] as Point[][],bottomCount:0}));
 for(let i=0;i<p.count;i+=3){
  const on=(y:number)=>[i,i+1,i+2].every(j=>Math.abs(p.getY(j)-y)<.001);
  const upper=levels.find(l=>on(l.top)),lower=levels.find(l=>on(l.bottom));
  if(upper)upper.triangles.push([i,i+1,i+2].map(j=>[p.getX(j),p.getZ(j)] as Point));
  else if(lower)lower.bottomCount++;
  else for(let j=i;j<i+3;j++)kept.push(p.getX(j),p.getY(j),p.getZ(j));
 }
 raw.dispose();
 const pieces:THREE.BufferGeometry[]=[];
 try{
  for(const level of levels){
   if(!level.triangles.length||!level.bottomCount)throw Error("Не найдены плоскости листа гнутой рамы");
   const rings=surfaceContours(level.triangles),depths=rings.map(r=>rings.filter(other=>other!==r&&inside(r[0],other)).length);
   const regions=rings.flatMap((ring,i)=>depths[i]%2?[]:[{ring,holes:rings.filter((r,j)=>depths[j]===depths[i]+1&&inside(r[0],ring)),shape:new THREE.Shape(ring.map(p=>new THREE.Vector2(...p)))}]);
   if(!regions.length)throw Error("Не найден контур плоскости гнутой рамы");
   for(const region of regions)for(const hole of region.holes)region.shape.holes.push(new THREE.Path(hole.map(p=>new THREE.Vector2(...p))));
   for(const h of drilling.holes.filter(h=>Math.abs(h.point[1]-level.top)<.001)){
    const [x,,z]=h.point,r=h.diameter/2,region=regions.find(a=>inside([x,z],a.ring)&&!a.holes.some(hole=>inside([x,z],hole)));
    const fits=region&&Array.from({length:48},(_,i)=>[x+r*Math.cos(i*Math.PI/24),z+r*Math.sin(i*Math.PI/24)] as Point).every(p=>inside(p,region.ring)&&!region.holes.some(hole=>inside(p,hole)));
    if(!fits)throw Error(`Отверстие ${h.id} выходит за плоскую часть рамы`);
    const circle=new THREE.Path();circle.absarc(x,z,r,0,Math.PI*2,true);region.shape.holes.push(circle);
    const wall=new THREE.CylinderGeometry(r,r,drilling.thickness,48,1,true).scale(-1,1,1).translate(x,(level.top+level.bottom)/2,z);
    pieces.push(wall.toNonIndexed());wall.dispose();
   }
   for(const region of regions)for(const upper of [true,false]){
    const face=new THREE.ShapeGeometry(region.shape,24).toNonIndexed();face.rotateX(Math.PI/2).translate(0,upper?level.top:level.bottom,0);
    if(upper){const a=face.getAttribute("position");for(let i=0;i<a.count;i+=3)for(let axis=0;axis<3;axis++){const tmp=a.getComponent(i,axis);a.setComponent(i,axis,a.getComponent(i+2,axis));a.setComponent(i+2,axis,tmp);}}
    pieces.push(face);
   }
  }
  pieces.push(new THREE.BufferGeometry().setAttribute("position",new THREE.Float32BufferAttribute(kept,3)));
  for(const g of pieces)for(const attribute of Object.keys(g.attributes))if(attribute!=="position")g.deleteAttribute(attribute);
  const merged=mergeGeometries(pieces)!;merged.computeVertexNormals();merged.computeBoundingBox();merged.computeBoundingSphere();return merged;
 }finally{for(const g of pieces)g.dispose();}
}
