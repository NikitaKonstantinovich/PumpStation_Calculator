import * as THREE from "three";
import { supportFittingPieces, type SupportFittings } from "./frame-supports";
import { ringGeometry } from "./insertion-renderer";

export function supportFittingsObject(fittings:SupportFittings):THREE.Group{
 const group=new THREE.Group(),material=new THREE.MeshStandardMaterial({color:0xc4c9cb,metalness:.65,roughness:.38});
 for(const piece of supportFittingPieces(fittings)){
  const g=piece.geometry;let geometry:THREE.BufferGeometry;
  if(g.kind==="hex"){
   const s=new THREE.Shape(),r=g.flatsMm!/Math.sqrt(3);
   for(let i=0;i<6;i++){const a=i*Math.PI/3;if(i)s.lineTo(r*Math.cos(a),r*Math.sin(a));else s.moveTo(r,0);}s.closePath();
   const hole=new THREE.Path();hole.absarc(0,0,g.innerMm/2,0,Math.PI*2,true);s.holes.push(hole);
   geometry=new THREE.ExtrudeGeometry(s,{depth:g.lengthMm,bevelEnabled:false,curveSegments:16}).rotateY(Math.PI/2);
  }else geometry=ringGeometry({kind:"tube",lengthMm:g.lengthMm,innerMm:g.innerMm,outerMm:g.outerMm});
  const mesh=new THREE.Mesh(geometry,material);mesh.position.set(...piece.position);mesh.rotation.set(...piece.rotation.map(n=>n*Math.PI/180) as [number,number,number]);group.add(mesh);
 }
 return group;
}
