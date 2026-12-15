import installation from "../../data/horizontal-pump-installation-reviewed.json";
import { preparedPumpCadModel } from "../model-editor/prepared-pump-cad";
import type { Pump } from "../pump-catalog";
import { positive, readPumpMountingCad, type Mounting } from "./types";

const reviewed = new Map(installation.rows.flatMap(row => {
  const cad = readPumpMountingCad(row.mounting?.cad);
  const boltDiameterMm = row.fasteners?.boltDiameterMm;
  const clampHeightMm = row.fasteners?.clampHeightMm;
  if (!cad || cad.sourceHash !== row.evidence.factoryStep?.sha256 ||
    !row.mounting?.verified || !positive(boltDiameterMm) || !positive(clampHeightMm) ||
    cad.pointsMm.length !== row.fasteners?.holeCount) return [];
  const preview = { sourceHash: cad.sourceHash, boltDiameterMm, clampHeightMm, pointsMm: cad.pointsMm };
  return [[row.variantId, { preview, drawingHash: row.evidence.sha256, source: row.mounting.fastenerSource ?? row.mounting.source }]] as const;
}));

export function reviewedPumpFastenerPreview(equipmentId: string) {
  return reviewed.get(equipmentId)?.preview;
}

/** Use the reviewed fastener on the same drawing layout, whose drilling is still provisional. */
export function completeDrawingPumpFasteners(pump: Pump | undefined, mounting: Mounting | null): Mounting | null {
  if (!pump || !mounting?.verified || !mounting.drillingRequiresReview || mounting.cad || mounting.foundationPlate ||
    mounting.datumFromInletMm === undefined || mounting.boltDiameterMm ||
    mounting.holes.some(hole => hole.diameterMm !== null)) return mounting;
  const match = reviewed.get(pump.id);
  if (!match || !mounting.source.includes(match.drawingHash) ||
    preparedPumpCadModel(pump)?.profile.sourceHash !== match.preview.sourceHash) return mounting;
  const { pointsMm, boltDiameterMm, clampHeightMm } = match.preview;
  const datum = mounting.datumFromInletMm;
  const recordedClamp = mounting.clampHeightMm ?? mounting.footThicknessMm;
  if (positive(recordedClamp) && Math.abs(recordedClamp - clampHeightMm) > 0.05) return mounting;
  if (pointsMm.length !== mounting.holes.length || !pointsMm.every(([flow, row]) =>
    mounting.holes.some(hole => Math.hypot(row - hole.x, flow - datum - hole.y) <= 0.25))) return mounting;
  return { ...mounting, boltDiameterMm, clampHeightMm, fastenerSource: match.source };
}
