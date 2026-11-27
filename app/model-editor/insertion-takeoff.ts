import { saddleStartMm } from "../collector-threaded-outlets";
import type { CollectorBranch, CollectorTemplate } from "./collector-types";
import type { InsertionGeometry, InsertionPiece, ConnectionPoint } from "./insertion-types";
import type { Vec3 } from "./model";

export const INSERTION_SADDLE_NOTE = "Ось врезки проходит через середину основной трубы. Заготовка подрезается по наружному радиусу трубы, отверстие в ближней стенке соответствует проходу сгона.";

export function insertionTankOutlet(g: Pick<InsertionGeometry, "kind" | "ports">) {
  return g.kind === "straight" ? g.ports?.find(p => p.purpose === "tank" && p.dn === 25) : undefined;
}

/** The nipple blank runs from the deepest point of its saddle to the free G1 face. */
export function insertionTakeoff(g: Pick<InsertionGeometry, "kind" | "pieces" | "ports">) {
  const outlet = insertionTankOutlet(g);
  if (!outlet) return;
  const pipe = g.pieces.find(p => p.id === "base"), nipple = g.pieces.find(p => p.id === "sensor-nipple");
  if (!pipe || !nipple || pipe.shape.kind !== "tube" || nipple.shape.kind !== "tube") return;
  const { outerMm, innerMm, lengthMm } = pipe.shape;
  const { outerMm: branchOd, innerMm: bore, lengthMm: blank, thread } = nipple.shape;
  if (!outerMm || !innerMm || !lengthMm || !branchOd || !bore || !blank ||
      !(innerMm > 0 && innerMm < outerMm && bore > 0 && bore < branchOd && branchOd <= outerMm && branchOd < lengthMm && blank > 0)) return;
  const start = saddleStartMm(outerMm, branchOd, 0), endMm = start + blank;
  if (endMm - (thread?.lengthMm ?? 0) <= outerMm / 2) return;
  const middle: Vec3 = [pipe.position[0] + lengthMm / 2, pipe.position[1], pipe.position[2]];
  const pose = { position: middle, rotation: [0, 0, 0] as Vec3 };
  const main: NonNullable<CollectorTemplate["main"]> = { componentId: pipe.componentId, outerMm, innerMm, lengthMm, source: pipe.source };
  const branch: CollectorBranch = {
    id: nipple.id, componentId: nipple.componentId, name: nipple.name, role: "instrument", portId: outlet.id, circuit: 0,
    origin: [0, 0, 0], axis: [0, 1, 0], innerMm: bore, outerMm: branchOd, endMm, blankLengthMm: blank,
    calculatedLengthMm: blank, joint: "saddle-on-surface", source: nipple.source,
    ...(thread ? { thread: { ...thread, designation: "G1", source: nipple.source } } : {}),
  };
  return { pipe, nipple, outlet, main, branch, pose, start };
}

/** Apply to a newly built or cloned legacy template, before any equipment uses its tank port. */
export function fitInsertionTakeoff(g: InsertionGeometry) {
  const takeoff = insertionTakeoff(g);
  if (!takeoff) return false;
  const { pipe, nipple, outlet, main, branch, pose, start } = takeoff;
  const [x, y, z] = pose.position;
  nipple.position = [x, y + start, z];
  nipple.rotation = [0, 0, 90];
  nipple.fidelity = "parametric";
  const legacyNote = "Монтажный вылет отсчитывается от наружной поверхности основы до торца сгона. Профиль сварного шва и глубина вварки относятся к изготовлению.";
  for (const entry of [nipple, outlet, ...nipple.ports]) {
    if (entry.source.includes(legacyNote)) {
      entry.source = entry.source.replace(legacyNote, INSERTION_SADDLE_NOTE).replace("Компоновочная длина ", "Длина заготовки ");
    }
  }
  const oldY = outlet.point[1];
  outlet.point = [x, y + branch.endMm, z];
  if (g.bounds[4] === oldY) {
    const radii = g.pieces.map(p => (p.shape.lipOuterMm ?? p.shape.outerMm ?? 0) / 2);
    g.bounds[4] = Math.max(...radii, ...g.ports.map(p => p.point[1]));
  }
  const weld = (piece: InsertionPiece, id: string, point: Vec3, axis: Vec3) => {
    const port: ConnectionPoint = { id, point, axis, up: [0, 0, 1], dn: 25, pn: outlet.pn, material: outlet.material,
      connection: "weld", purpose: "weld", plane: "weld-end", provisional: false, source: nipple.source };
    piece.ports = [...piece.ports.filter(p => p.id !== id), port];
  };
  weld(pipe, "tank-weld", [main.lengthMm / 2, main.outerMm / 2, 0], [0, 1, 0]);
  weld(nipple, "saddle", [main.outerMm / 2 - start, 0, 0], [-1, 0, 0]);
  g.joints = [...g.joints.filter(j => j.kind !== "saddle"),
    { a: { piece: pipe.id, port: "tank-weld" }, b: { piece: nipple.id, port: "saddle" }, kind: "saddle", confirmed: true }];
  return true;
}
