import type { SpecItem } from "./project-config";
import type { InstalledInsertion } from "./calculated-insertion";
import type { InsertionTemplate } from "./model-editor/insertion-types";
import stamps from "../data/stamped-loose-flanges.json";
import galvanized from "../data/galvanized-insert-flanges.json";

export const PUMP_FLANGE_EXECUTION = "dn65-pn16-four-hole";
const stockId = "фланцы-006-r0116";
const galvanizedStock = galvanized.parts.find(part => part.dn === 65 && !part.pumpSide)!;
const galvanizedPump = galvanized.parts.find(part => part.dn === 65 && part.pumpSide)!;
export const pumpFlangeExecutionId = `${stockId}:4-hole`;
export const pumpFlangeExecutionSource = "Сверловка 4 отверстия подтверждена пользователем по STEP NIS80-65-160/5.5. Геометрия ответного свободного фланца: HECO LF-076-GPR, DN65 PN10/16, PCD145, 4×Ø17,5; https://www.heco.de/webservice/downloads/product-sheet/118/de/heco-Produktblatt-118-Edelstahl-Lose-Flansche-aus-Blech-gepresst-PN-10-16.pdf";
const priceNote = "Цена предварительная, по базовой позиции DN65 из каталога; отдельная цена четырёхотверстного исполнения не задана.";

/** An installed execution is separate from the immutable published insertion. */
export function installedPumpFlange(a: InstalledInsertion) {
  if (a.pumpFlangeExecution !== PUMP_FLANGE_EXECUTION) return null;
  const c = a.snapshot.calculation, side = a.reversed ? "right" : "left";
  if (c.material !== "aisi304" || c.pn !== 16 || (side === "left" ? c.dnLarge : c.dnSmall ?? c.dnLarge) !== 65 || c.configuration[side].connection !== "collar") return null;
  const flange = c.bom.find(p => p.role === `${side}-looseFlange` && p.kind === "looseFlange" && (p.componentId === stockId || p.componentId === galvanizedStock.id));
  const collar = c.bom.find(p => p.role === `${side}-collar` && p.componentId === "воротники-002-r0035");
  if (!flange || !collar) return null;
  const zinc = flange.componentId === galvanizedStock.id;
  const part = zinc ? galvanizedPump : stamps.parts["65"];
  return { side, flange, part, stock: zinc ? galvanizedStock : stamps.parts["65-PN16-8"],
    id: zinc ? galvanizedPump.id : pumpFlangeExecutionId, thickness: part.dimensions.lengthMm + 3,
    holes: part.dimensions.boltHoles, source: zinc ? `Ответный оцинкованный ПФСОР Ц DN65 для NIS80-65-160/5.5. ${galvanizedPump.basis}` : pumpFlangeExecutionSource };
}

export function adoptPumpMatingFlange(row: SpecItem, pumpId?: string) {
  if (row.insertionAssembly?.pumpFlangeExecution) {
    row.insertionAssembly = {...row.insertionAssembly}; delete row.insertionAssembly.pumpFlangeExecution;
  }
  if (pumpId !== "ES:variant:c4c73a42735354919429ee87" || row.section !== "discharge" || row.insertionRequirement?.purpose !== "pump-transition" || !row.insertionAssembly) return;
  const candidate = {...row.insertionAssembly, pumpFlangeExecution: PUMP_FLANGE_EXECUTION as typeof PUMP_FLANGE_EXECUTION};
  const execution = installedPumpFlange(candidate);
  if (!execution) return;
  row.insertionAssembly = candidate;
  row.status = "confirmation";
  row.technicalNotes = [...(row.technicalNotes ?? []), execution.source, priceNote];
  row.description = [row.description, execution.source, priceNote].filter(Boolean).join(" ");
}

export function pumpMatingFlangeBom(a: InstalledInsertion, parts: InstalledInsertion["snapshot"]["calculation"]["bom"]) {
  const execution = installedPumpFlange(a);
  return execution ? parts.map(p => p.role === execution.flange.role ? {...p, componentId: execution.id,
    name: execution.part.name, source: `${execution.source}; ${priceNote} ${p.source ?? ""}`} : p) : parts;
}

export function pumpMatingFlangeTemplate(template: InsertionTemplate, a: InstalledInsertion): InsertionTemplate {
  const execution = installedPumpFlange(a);
  if (!execution) return template;
  const original = template.geometry.pieces.find(p => p.id === `${execution.side}-loose`);
  if (!original || (original.componentId !== execution.flange.componentId && original.componentId !== execution.id) || original.shape.kind !== "flange") return template;
  const originalDims = original.componentId === execution.id ? execution.part.dimensions : execution.stock.dimensions;
  if (Object.entries(originalDims).some(([key, value]) => original.shape[key as keyof typeof originalDims] !== value)) return template;
  const part = execution.part, copy = structuredClone(template);
  const piece = copy.geometry.pieces.find(p => p.id === original.id)!;
  piece.componentId = execution.id; piece.name = part.name;
  piece.source = execution.source;
  piece.shape = {kind:"flange", ...part.dimensions, stampedHash:part.sourceHash};
  // Ports describe the same sealing plane; changing a loose ring never moves the pipework.
  for (const port of [...piece.ports, ...copy.geometry.ports.filter(p => p.id === execution.side)]) {
    port.boltHoles = part.dimensions.boltHoles; port.boltCircleMm = part.dimensions.boltCircleMm; port.boltHoleMm = part.dimensions.boltHoleMm;
  }
  copy.warnings = [...new Set([...copy.warnings.filter(s => !s.includes("Italvalvole 14474")),execution.source])];
  return copy;
}
