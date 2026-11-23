export type SurfacePoint=[number,number];
export const insideSurface=(p:SurfacePoint,ring:SurfacePoint[])=>{
 let result=false;
 for(let i=0,j=ring.length-1;i<ring.length;j=i++){
  const a=ring[i],b=ring[j];
  if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])result=!result;
 }
 return result;
};
/** Recover the native outline, including separate feet and rounded corners,
 * by discarding shared triangle edges. */
export function surfaceContours(triangles:SurfacePoint[][]):SurfacePoint[][]{
 const points=new Map<string,SurfacePoint>(),edges=new Map<string,{a:string;b:string;count:number}>();
 for(const triangle of triangles)for(let i=0;i<3;i++){
  const keys=[triangle[i],triangle[(i+1)%3]].map(p=>{const key=p.map(n=>n.toFixed(4)).join(",");points.set(key,p);return key;});
  if(keys[0]===keys[1])continue;
  const [a,b]=keys.sort(),key=a+"/"+b,edge=edges.get(key);
  if(edge)edge.count++;else edges.set(key,{a,b,count:1});
 }
 const adjacent=new Map<string,string[]>();
 for(const {a,b,count}of edges.values())if(count===1){adjacent.set(a,[...(adjacent.get(a)??[]),b]);adjacent.set(b,[...(adjacent.get(b)??[]),a]);}
 if([...adjacent.values()].some(neighbors=>neighbors.length!==2))throw Error("Контур плоскости гнутой рамы не замкнут");
 const visited=new Set<string>(),rings:SurfacePoint[][]=[];
 for(const first of adjacent.keys()){
  if(visited.has(first))continue;
  const ring:SurfacePoint[]=[];let current=first,previous="";
  do{
   if(visited.has(current))throw Error("Пересечение контура гнутой рамы");
   visited.add(current);ring.push(points.get(current)!);
   const next=adjacent.get(current)!.find(p=>p!==previous)!;previous=current;current=next;
  }while(current!==first);
  if(ring.length>=3)rings.push(ring);
 }
 return rings;
}
