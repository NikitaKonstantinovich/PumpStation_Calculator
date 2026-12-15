import type { BindingCatalog } from "./collector-catalog";
import type { ComponentsDatabase } from "./component-database-types";
import { makeInsertCatalog } from "./component-insert-catalog";
import { applyInsertPipeFlangeOffset } from "./component-insert-calculations";
import { baseFlangeFaceToPipeEndMm } from "./base-values";
import { insertionGeometryContext } from "./insertion-geometry-context";
import { lineGeometry } from "./line-geometry-catalog";
import { corePrepareInsertionTemplate } from "./model-editor/insertion-template";
import type { LineCatalog } from "./model-editor/line-types";
import { lineGeometryIds } from "./model-editor/specification-models";
import type { ProjectConfig, SettingsEntity, SpecEntity } from "./project-config";
import type { AssemblyComponent } from "./suction-catalog";
import flangeReference from "../data/flange-dimensions.json";
import { readFlangeDimensions } from "./flange-dimensions";
import { derivedFlangeRows } from "./flange-verification";

function contextFor(database: ComponentsDatabase) {
  const version = database.collectorCatalog.version.match(/:([a-f\d]{64}):(.+)$/i);
  const items = (database.items as AssemblyComponent[]).map((item, index) => ({
    ...item, tableId: item.tableId ?? item.id.replace(/-r\d+$/, ""), sourceSheet: item.sourceSheet ?? item.catalogId, sourceRow: item.sourceRow ?? index + 1,
    prices: item.prices.map(price => ({sourceColumn: "", ...price})),
  }));
  const source: BindingCatalog = {items: derivedFlangeRows(database.items, items, "geometry"), source: { sha256: version?.[1] ?? "", importedAt: version?.[2] ?? database.collectorCatalog.version }};
  const catalog = makeInsertCatalog(source);
  const context = insertionGeometryContext(source, catalog), byId = new Map(items.map(item => [item.id, item]));
  // Older product snapshots retain a publication hash, not the workbook hash. Recheck each
  // managed dimension against the exact catalogue row, its execution and its saved field value.
  if (!version) for (const part of catalog.parts) {
    if (part.kind !== "weldFlange" && part.kind !== "looseFlange") continue;
    const item = byId.get(part.id);
    if (item) context.flanges[part.id] = readFlangeDimensions(item, part.pn, flangeReference).dimensions;
  }
  return { catalog, context, byId };
}

const contexts = new WeakMap<ComponentsDatabase["items"], ReturnType<typeof contextFor>>();

/** Measure with the same installation faces as the viewer, using the station's pinned catalogue and saved insertions. */
export function stationLineGeometry(project: ProjectConfig, database: ComponentsDatabase): LineCatalog {
  let cached = contexts.get(database.items);
  if (!cached) { cached = contextFor(database); contexts.set(database.items, cached); }
  const { byId } = cached;
  const settings = project.entities["station-settings"] as SettingsEntity;
  const catalog = applyInsertPipeFlangeOffset(cached.catalog, baseFlangeFaceToPipeEndMm(settings.baseValues?.values));
  const context = { ...cached.context, catalog };
  const rows = (project.entities["station-spec"] as SpecEntity).items;
  const result: LineCatalog = {version: 1, revision: catalog.version, items: {}, issues: []};
  for (const id of lineGeometryIds(project)) {
    const row = rows.find(item => item.equipmentId === id && item.insertionAssembly);
    const snapshot = row?.insertionAssembly?.snapshot;
    const item = byId.get(id) ?? (row && {id, family: row.name, catalogId: "расчётные-вставки", fields: [], prices: []});
    if (!item) continue;
    const geometry = lineGeometry(item, catalog, context);
    if (snapshot) {
      try {
        const template = {...corePrepareInsertionTemplate(snapshot.calculation, context, snapshot), geometryKey: snapshot.id + ":" + snapshot.revision};
        Object.assign(geometry, {template, shape: undefined, length: template.geometry.totalLengthMm, ports: template.geometry.ports,
          bounds: template.geometry.bounds, issues: [...template.issues, ...template.warnings], fidelity: template.status === "incomplete" ? "outline" : "parametric"});
      } catch (error) {
        geometry.issues.push(error instanceof Error ? error.message : "Не определена монтажная длина вставки.");
      }
    }
    result.items[id] = geometry;
  }
  return result;
}
