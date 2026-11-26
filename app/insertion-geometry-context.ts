import flangeReference from "../data/flange-dimensions.json";
import bindings from "../data/insertion-model-bindings.json";
import projectFittings from "../data/dn65-project-fittings.json";

import type { InsertCatalog, InsertPart } from "./component-insert-calculations";
import type { BindingCatalog } from "./collector-catalog";
import { readFlangeDimensions } from "./flange-dimensions";
import { type InsertGeometryContext } from "./model-editor/insertion-template";
import type { Bounds, Vec3 } from "./model-editor/model";


export function insertionGeometryContext(source: BindingCatalog, catalog: InsertCatalog): InsertGeometryContext {
  const flanges: InsertGeometryContext["flanges"] = {}, models: InsertGeometryContext["models"] = {};
  const byId = new Map(source.items.map(item => [item.id, item]));
  for (const part of catalog.parts) {
    if (part.kind === "weldFlange" || part.kind === "looseFlange") {
      const item = byId.get(part.id);
      if (item) flanges[part.id] = readFlangeDimensions(item, part.pn, flangeReference, source.source.sha256).dimensions;
    }
    const candidate = bindings.rows.find(r => r.kind === part.kind && (!r.componentId || r.componentId === part.id) && (!r.sourceSha256 || r.sourceSha256 === source.source.sha256)
      && Object.entries(r.match).every(([key, expected]) => part[key as keyof InsertPart] === expected));
    if (candidate) models[part.id] = { hash: candidate.hash, bounds: candidate.bounds as Bounds, position: candidate.position as Vec3, rotation: candidate.rotation as Vec3, source: candidate.source };
    const collar = projectFittings.collar;
    if (part.id === collar.componentId && part.kind === "collar" && Object.entries(collar.match).every(([k,v]) => part[k as keyof InsertPart] === v)) {
      models[part.id] = { hash: collar.sourceHash, bounds: collar.bounds as Bounds, position: [0,0,0], rotation: [0,0,0], source: collar.name };
    }
  }
  return { catalog, flanges, models };
}
