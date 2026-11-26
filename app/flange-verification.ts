import { catalogPressures } from "./flange-dimensions";
import type { JointFlangeDimensions } from "./joint-flange-dimensions";
import type { AssemblyComponent } from "./suction-catalog";

type Items = AssemblyComponent[];
type Projection = "station" | "geometry" | "hydraulic" | "lineHardware";
type View = {
  index?: { pressures: ReadonlyMap<string, number>; byDn: Map<number, Items> };
  joints: Map<string, JointFlangeDimensions>;
  projections: Partial<Record<Projection, View>>;
};
const newView = (): View => ({ joints: new Map(), projections: {} });
// Keys are private row arrays created for one verification, never the shared
// published array. Clones made by importers have no entry in this registry.
const views = new WeakMap<Items, View>();

// Published field values are JSON. A shallowly frozen import can still have an
// editable PN cell, source row, header or dimension and must use fresh lookups.
function frozenValue(value: unknown): boolean {
  return value === null || typeof value !== "object" ||
    (Object.isFrozen(value) && Object.values(value).every(frozenValue));
}

export function verificationFlangeRows(published: Items, snapshots: WeakMap<Items, Items>): Items {
  if (!Object.isFrozen(published)) return published;
  const existing = snapshots.get(published);
  if (existing) return existing;
  if (!published.every(row => Object.isFrozen(row) && Object.isFrozen(row.fields) &&
    row.fields.every(field => Object.isFrozen(field) && Object.isFrozen(field.headerPath) && frozenValue(field.value)))) return published;
  const rows = published.slice();
  Object.freeze(rows);
  snapshots.set(published, rows);
  views.set(rows, newView());
  return rows;
}

/** Only these read-only projections of a pinned catalogue can share lookups.
 * Price overlays retain every field used for pressure, geometry and provenance.
 * Geometry fills missing table IDs/source rows and needs its own index. */
export function derivedFlangeRows<T extends Items>(original: Items, rows: T, projection: Projection | "prices"): T {
  const parent = views.get(original);
  if (parent && original !== rows) {
    const view = projection === "prices" ? parent : (parent.projections[projection] ??= newView());
    views.set(rows, view);
  }
  return rows;
}

export function flangeRowDn(item: AssemblyComponent) {
  const value = item.fields.find(field => field.headerPath.at(-1) === "DN")?.value;
  return Number(String(value ?? "").replace(/^DN\s*/i, ""));
}

export function verificationFlangeIndex(items: Items) {
  const view = views.get(items);
  if (!view) return;
  if (!view.index) {
    const byDn = new Map<number, Items>();
    // Pressure donors may belong to any family. Candidates retain the original
    // ordering even when table/source ordering differs from it.
    const pressures = catalogPressures(items);
    for (const item of items) {
      if (item.catalogId !== "фланцы" && item.catalogId !== "воротники" && item.catalogId !== "трубы") continue;
      const size = flangeRowDn(item);
      const bucket = byDn.get(size);
      if (bucket) bucket.push(item);
      else byDn.set(size, [item]);
    }
    view.index = { pressures, byDn };
  }
  return view.index;
}

export const verificationFlangeJoints = (items: Items) => views.get(items)?.joints;
