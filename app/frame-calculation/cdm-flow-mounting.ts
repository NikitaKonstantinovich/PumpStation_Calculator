import registry from "../../data/cdm-flow-registry.json";
import type { Mounting, PumpMountingCad } from "./types";

type FlowModel = {
  source: string; sourceHash: string; bounds: number[];
  ports: Array<{id: string; point: number[]}>;
  flowReview?: {status: string; audit: string; previousNormalizedHash: string; flowNormalized?: number[]};
};
const corrections = new Map((registry.models as FlowModel[]).filter(model =>
  model.flowReview?.status === "confirmed_corrected" && model.flowReview.audit === "cdm-casing-arrow-v1" &&
  JSON.stringify(model.flowReview.flowNormalized) === "[1,0,0]"
).map(model => [model.flowReview!.previousNormalizedHash, model]));

/** Apply exactly the rigid transform recorded by prepare-cdm-flow-review.py.
 * A pinned pre-correction mounting remains usable with its reviewed CAD successor.
 * Unknown hashes or envelopes are never treated as interchangeable models. */
export function flowReviewedMounting(mounting: Mounting): Mounting {
  const cad = mounting.cad, corrected = cad && corrections.get(cad.sourceHash);
  if (!mounting.verified || !cad || !corrected || cad.pointsMm.length !== mounting.holes.length) return mounting;
  const length = corrected.ports.find(port => port.id === "outlet")?.point[0];
  if (typeof length !== "number" || !Number.isFinite(length) || length <= 0) return mounting;
  const b = cad.boundsMm;
  const bounds: PumpMountingCad["boundsMm"] = [length-b[3], -b[4], b[2], length-b[0], -b[1], b[5]];
  if (corrected.bounds.length !== 6 || bounds.some((value, i) => Math.abs(value-corrected.bounds[i]) > .05)) return mounting;
  const turn = ([x,y,z]: PumpMountingCad["anchorMm"]): PumpMountingCad["anchorMm"] => [length-x, -y || 0, z];
  const anchor = turn(cad.anchorMm), points = cad.pointsMm.map(turn);
  return {
    ...mounting, source: `${mounting.source}; привязка к CAD после проверки потока: ${corrected.source}`,
    bounds: {minX: bounds[1]-anchor[1], maxX: bounds[4]-anchor[1], minY: bounds[0]-anchor[0], maxY: bounds[3]-anchor[0]},
    holes: mounting.holes.map((hole, i) => ({...hole, x: points[i][1]-anchor[1], y: points[i][0]-anchor[0]})),
    cad: {sourceHash: corrected.sourceHash, boundsMm: bounds, anchorMm: anchor, pointsMm: points},
  };
}
