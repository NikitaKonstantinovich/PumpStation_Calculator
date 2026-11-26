import { sha256 } from "./auth-server";
import type { InsertCalculation, InsertCatalog } from "./component-insert-calculations";
import type { InsertSource } from "./component-insert-catalog-server";
import { insertionGeometrySignature, prepareInsertionTemplate } from "./model-editor/insertion-template";
import type { InsertionTemplate } from "./model-editor/insertion-types";
import { insertionGeometryContext } from "./insertion-geometry-context";
export { insertionGeometryContext } from "./insertion-geometry-context";
export async function insertion3d(row: InsertCalculation, source: InsertSource, catalog: InsertCatalog, record: { id: string; revision: number } | null, angle: number): Promise<InsertionTemplate> {
  const template = prepareInsertionTemplate(row, insertionGeometryContext(source, catalog), record, angle);
  return { ...template, geometryKey: await sha256(insertionGeometrySignature(template)) };
}
