import type { ElevationInsertionFittings } from "../elevation-insertion-bom";
import type { ElevationRoute } from "../elevation-route";
import type { SpecItem } from "../project-config";
import { elevationGeometryKey, type ConnectionPoint, type InsertionGeometry, type InsertionPiece, type InsertionShape, type InsertionTemplate } from "./insertion-types";
import type { LineCatalog } from "./line-types";
import type { Component, Port, Vec3 } from "./model";

/** Local +X is the horizontal collector-to-valve direction and +Z is station up. */
export function elevationTemplate(route: ElevationRoute, fittings: ElevationInsertionFittings, row: SpecItem, armature: Port, data: LineCatalog): InsertionTemplate | undefined {
  const {outerDiameterMm: outer, innerDiameterMm: inner} = fittings;
  if (route.issue || !outer || !inner || inner >= outer || fittings.endLengthMm === null) return;
  const {angleDeg, radiusMm: radius, deltaZMm: dz} = route;
  const bendSection = fittings.bend.section ?? {outerMm:outer,innerMm:inner};
  if (angleDeg > 0 && radius <= bendSection.outerMm / 2) return;
  const sign = Math.sign(dz), angle = angleDeg * Math.PI / 180;
  const run = radius * Math.sin(angle), rise = radius * (1 - Math.cos(angle));
  const pieces: InsertionPiece[] = [], issues: string[] = [], warnings: string[] = [];
  type Stock = Pick<ElevationInsertionFittings["pipe"], "componentId" | "name" | "source">;
  function add(id: string, stock: Stock, shape: InsertionShape, position: Vec3, rotation: Vec3, fidelity: InsertionPiece["fidelity"] = "parametric") {
    pieces.push({id, componentId:stock.componentId ?? id, name:stock.name, role:id, auxiliary:id === "armature-loose",
      shape, position, rotation, ports:[], source:stock.source, fidelity});
  }
  function tube(id: string, length: number, pos: Vec3, rot: Vec3) {
    if (length > 1e-6) add(id,fittings.pipe,{kind:"tube",outerMm:outer!,innerMm:inner!,lengthMm:length},pos,rot);
  }
  const exitX = 2 * run + route.diagonalMm * Math.cos(angle);
  if (angleDeg > 1e-6) {
    if (!fittings.bend.section) warnings.push("Размеры стенки отвода не подтверждены. Для 3D принято сечение присоединяемой трубы.");
    const elbow: InsertionShape = {kind:"elbow", ...bendSection, bendRadiusMm:radius, bendAngleDeg:angleDeg};
    add("first-bend", fittings.bend, elbow, [0,0,0], sign > 0 ? [0,0,0] : [180,0,0]);
    tube("diagonal-pipe", route.diagonalMm, [run,0,sign * rise], [0,-sign * angleDeg,0]);
    // The second bend is modelled from its horizontal face back toward the diagonal.
    add("second-bend", fittings.bend, elbow, [exitX,0,dz], sign > 0 ? [0,180,0] : [0,0,180]);
  }
  tube("horizontal-pipe", route.horizontalPipeMm, [exitX,0,dz], [0,0,0]);
  let x = exitX + route.horizontalPipeMm, z = dz;
  const backward: Vec3 = [0,0,180];
  let lip = 0;
  for (const part of fittings.endPieces) {
    if (!part.componentId || part.lengthMm === null) return;
    const g = data.items[part.componentId], length = part.lengthMm;
    let shape: InsertionShape = g?.shape ?? {kind:"marker"};
    let fidelity: InsertionPiece["fidelity"] = shape.kind === "marker" ? "missing" : g.fidelity;
    let id: string = part.role, rotation: Vec3 = [0,0,0], origin: Vec3 = [x,0,z];
    if (part.role === "reducer") {
      const offset = part.eccentric && part.outerDiameterMm && part.outletDiameterMm ? (part.outerDiameterMm - part.outletDiameterMm)/2 : 0;
      if (shape.kind === "reducer-outline" && part.outletDiameterMm && part.outerDiameterMm && part.outletDiameterMm > part.outerDiameterMm) {
        origin = [x + length,0,z + offset]; rotation = backward;
      }
      z += offset;
    } else if (part.role === "threadEnd") {
      if (shape.kind === "marker" && part.outerDiameterMm && length > 0) {
        const bore = g?.wall ? part.outerDiameterMm - 2 * g.wall : null;
        shape = {kind:"tube", lengthMm:length, outerMm:part.outerDiameterMm, ...(bore && bore > 0 ? {innerMm:bore} : {})};
        fidelity = bore && bore > 0 ? "parametric" : "outline";
        warnings.push("Сгон показан по наружному диаметру и длине. Профиль резьбы упрощён.");
      }
    } else if (part.role === "looseFlange") {
      id = "armature-loose"; rotation = backward; origin = [x - lip,0,z];
    } else {
      id = part.role === "weldFlange" ? "armature" : "armature-collar"; rotation = backward; origin = [x + length,0,z];
      if (part.role === "weldFlange" && shape.kind === "flange" && part.targetBoreMm && shape.innerMm && shape.outerMm
          && part.targetBoreMm > shape.innerMm && part.targetBoreMm < shape.outerMm) shape = {...shape,innerMm:part.targetBoreMm};
      lip = part.thicknessMm ?? 0;
    }
    if (shape.kind === "marker") issues.push(`Нет геометрии детали «${part.name}».`);
    add(id,part,shape,origin,rotation,fidelity);
    x += length;
  }
  const source = row.description || row.name;
  const thread = fittings.endPieces.find(piece => piece.role === "threadEnd");
  const port = (id: string, point: Vec3, connection: ConnectionPoint["connection"], dn: number): ConnectionPoint => ({
    id, point, axis:[id === "collector" ? -1 : 1,0,0], up:[0,0,1], provisional:true,
    material:fittings.material, dn, pn:fittings.pn, source,
    purpose:connection === "weld" ? "weld" : "connection", connection,
    plane:connection === "weld" ? "weld-end" : connection === "threaded" ? "thread-reference" : "mating-face",
    ...(connection === "threaded" ? {gender:"male",thread:thread?.thread ?? armature.thread,
      ...(thread?.threadLengthMm && {threadDepthMm:thread.threadLengthMm})} : {}),
  });
  const ports = [port("collector",[0,0,0],"weld",fittings.branchDn),port("armature",[x,0,z],fittings.connection,fittings.valveDn)];
  const endReach = Math.max(outer,...pieces.flatMap(p => [p.shape.outerMm ?? 0,p.shape.lipOuterMm ?? 0,p.shape.smallOuterMm ?? 0]))/2;
  const geometry: InsertionGeometry = { version:1,ruleVersion:1,kind:"elevation",baseLengthMm:route.horizontalMm,totalLengthMm:x,eccentricAngleDeg:0,
    pieces,ports,joints:[],bounds:[-endReach,-endReach,Math.min(0,z,dz)-endReach,x+endReach,endReach,Math.max(0,z,dz)+endReach]};
  return { version:1, geometryKey:elevationGeometryKey(geometry), geometry, issues, warnings,
    status:issues.length ? "incomplete" : "layout", source:{recordId:null, identityKey:row.assemblyRole ?? row.position,
      revision:1, name:row.name, pn:fittings.pn, material:fittings.material, price:row.price ?? null}};
}

export function elevationComponent(pumpId: string, row: SpecItem, armature: Port, data: LineCatalog, position: Vec3, rotation: Vec3): Component | undefined {
  const insertion = row.elevationInsertion;
  if (!insertion) return;
  const {circuit, side, route, fittings} = insertion;
  const template = elevationTemplate(route,fittings,row,armature,data);
  if (!template) return;
  const {bounds, ports} = template.geometry;
  const role = row.assemblyRole ?? "elevation-insertion";
  return {id:`line-${pumpId}-${side}-elevation`,name:row.name,kind:"equipment",sourceKey:role,
    sourceNote:row.description || row.name,position,rotation,hidden:false,locked:false,opacity:1,
    ports,bounds,insertion:{template,hiddenPieceIds:[]},
    parameters:{length:route.horizontalMm,width:bounds[4]-bounds[1],height:bounds[5]-bounds[2],diameter:fittings.outerDiameterMm!,routeOffset:0},
    line:{version:1,circuit,pumpId,side,role,specPosition:row.position,instance:0,quantity:1,sequence:100,
      fidelity:template.status === "incomplete" ? "outline" : "parametric", length:route.horizontalMm,issues:template.issues,
      ports:["armature","collector"], baseline:{position:[...position],rotation:[...rotation]}, geometryRevision:template.geometryKey}};
}
