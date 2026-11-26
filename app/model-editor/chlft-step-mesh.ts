import type { BufferGeometry } from "three";
import measured from "../../data/chlft-step-meshes.json";
import { chlftExecution } from "./chlft-layout";
import type { Bounds, Port } from "./model";

type Solid = { kind: string; first: number; end: number; bounds: number[]; meshBounds?: number[] };
type MeshRecord = {
  triangleCount: number; positionFnv32: string; bounds: number[]; outlet: number[]; feet: number[][];
  bore: number; baseHalfWidth: number; motorRadius: number; solids: Solid[];
};
const models: Record<string, MeshRecord> = measured.models;
const close = (a: number, b: number, tolerance = .01) => Math.abs(a - b) <= tolerance;
const same = (a: readonly number[], b: readonly number[], tolerance = .01) =>
  a.length === b.length && a.every((n, i) => close(n, b[i], tolerance));
const ramp = (v: number, low: number, high: number) => Math.min(1, Math.max(0, (v - low) / (high - low)));
const smooth = (v: number, low: number, high: number) => {
  const t = ramp(v, low, high);
  return t * t * (3 - 2 * t);
};

function matchesStl(source: BufferGeometry, record: MeshRecord) {
  const position = source.getAttribute("position");
  if (source.index || !position || position.itemSize !== 3 || position.count !== record.triangleCount * 3 ||
    !("array" in position) || !(position.array instanceof Float32Array)) return false;
  // STLLoader preserves the binary STL's ordered float32 vertices. The registry also
  // records the full raw file SHA-256, independently checked when preparing the data.
  const a = position.array, bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let hash = 2166136261;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0") === record.positionFnv32;
}

/** Adapt only this instance's display copy. No coordinates flow back into the archived source or STEP export. */
export function adaptChlftStepMesh(source: BufferGeometry, equipmentId: string, sourceHash: string,
  bounds: Bounds, ports: Port[], direct = false): BufferGeometry | undefined {
  const execution = chlftExecution(equipmentId), ref = models[sourceHash];
  if (!execution || execution.model.referenceStepHash !== sourceHash || !ref) return;
  const d = execution.model.dimensions;
  const motor = execution.offer.phase === 1 ? d.singlePhase : d.threePhase;
  if (!motor || bounds?.length !== 6 || !bounds.every(Number.isFinite) ||
      !close(bounds[0], 0) || !close(bounds[3], motor.lengthMm) || !close(bounds[2], -d.inletAxisHeightMm) ||
      !close(bounds[5] - bounds[2], motor.heightMm)) return;
  const inlet = ports.find(p => p.id === "inlet"), outlet = ports.find(p => p.id === "outlet");
  if (!inlet?.axis || !outlet?.axis || !same(inlet.point,[0,0,0]) || !same(inlet.axis,[-1,0,0],1e-6) ||
      !same(outlet.axis,[0,0,1],1e-6) || !same(outlet.point,[d.inletToOutletAxisMm,0,d.outletFaceHeightMm-d.inletAxisHeightMm])) return;
  const holes = ports.filter(p => p.id.startsWith("frame-foot-"));
  const dx = d.firstRowFromInletMm - Math.min(...ref.feet.map(p => p[0]));
  const dz = bounds[2] - ref.bounds[2];
  if (holes.length !== 4 || !ref.feet.every(([x,y,z]) => holes.some(p => close(p.boreMm ?? 0,ref.bore) &&
      same(p.point,[x + dx,y,z + dz]) && p.axis && same(p.axis,[0,0,-1],1e-6))) || !matchesStl(source,ref)) return;
  if (direct) {
    if (execution.offer.phase !== 3 || !same(ref.bounds,bounds,1) || !same(ref.outlet,outlet.point) || !close(dx,0) || !close(dz,0)) return;
    return source.clone();
  }

  const result = source.clone(), positions = result.getAttribute("position");
  const diameterRatio = motor.motorDiameterMm / (2 * ref.motorRadius);
  const separateBase = ref.solids.some(part => part.kind === "base");
  // The outer edges of two integrated feet are wider in STEP. Preserve the entire bore
  // and its surrounding land, moving only material outside the drilled mounting line.
  const safeHalfWidth = Math.max(...ref.feet.map(p => Math.abs(p[1]))) + ref.bore / 2 + 1;
  const baseEdge = (y: number) => y + Math.sign(y) * (d.baseWidthMm / 2 - ref.baseHalfWidth) * ramp(Math.abs(y), safeHalfWidth, ref.baseHalfWidth);
  const endMargin = (d.baseLengthMm - d.holePitchLengthMm) / 2;
  const frontEdge = Math.min(...ref.feet.map(f => f[0])) - endMargin;
  const rearEdge = Math.max(...ref.feet.map(f => f[0])) + endMargin;
  for (const part of ref.solids) {
    const meshBox = part.meshBounds ?? part.bounds;
    const startX = part.bounds[0], endX = meshBox[3];
    for (let i = part.first * 3; i < part.end * 3; i++) {
      const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
      if (part.kind === "base") {
        positions.setXYZ(i,x + dx,baseEdge(y),z + dz);
      } else if (part.kind === "hydraulic") {
        // Only 12-50 needs a 4 mm shorter outlet neck. Its face and the surrounding
        // 20 mm of nozzle move rigidly, while the inlet and cylindrical casing keep their position.
        const shift = smooth(z,ref.outlet[2] - 50,ref.outlet[2] - 20);
        positions.setXYZ(i,x + shift * (outlet.point[0] - ref.outlet[0]),y,z + shift * (outlet.point[2] - ref.outlet[2]));
      } else if (part.kind === "motor") {
        // Leave the motor's front register at the casting. Length changes are confined
        // to the electrical drive. Its terminal box follows the catalogue phase height.
        const body = smooth(x,startX + 2,startX + 24);
        const axial = x + (bounds[3] - endX) * ramp(x,startX,endX);
        const radial = 1 + body * (diameterRatio - 1);
        const upper = smooth(z,ref.motorRadius * .72,meshBox[5]);
        const height = z * radial + upper * (bounds[5] - meshBox[5] * diameterRatio);
        const width = y * radial;
        // The lateral envelope includes phase-specific terminal-box clearance.
        const sideRatio = y < 0 ? Math.abs(bounds[1]/meshBox[1]) : bounds[4]/meshBox[4];
        const lateral = Math.abs(width) > Math.abs(y) * sideRatio ? y * sideRatio : width;
        const onFoot = smooth(x,frontEdge - 20,frontEdge) * (1 - smooth(x,rearEdge,rearEdge + 20));
        const foot = separateBase ? 0 : onFoot * (1 - smooth(z,ref.bounds[2] + execution.model.baseFasteners.clampHeightMm + 2,ref.bounds[2] + 44));
        positions.setXYZ(i, axial + foot * (x + dx - axial), lateral + foot * (baseEdge(y) - lateral), height + foot * (z + dz - height));
      }
    }
  }
  positions.needsUpdate = true;
  result.computeVertexNormals();
  result.computeBoundingBox();
  result.computeBoundingSphere();
  return result;
}

