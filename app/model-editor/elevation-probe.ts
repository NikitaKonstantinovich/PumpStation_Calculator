import { projectFrameSelection } from "../frame-selection";
import type { ProjectConfig, SpecEntity } from "../project-config";
import type { Pump } from "../pump-catalog";
import { buildStationLayout, placeStationPumps, rotate, subtract, worldPoint, type Assembly, type ProfileCatalog, type Vec3 } from "./model";
import type { LineCatalog, ThreadFitPort } from "./line-types";

export type ElevationBranchEndpoint = {
  circuit: 1 | 2; pumpId: string; side: "suction" | "discharge";
  horizontalMm: number; deltaZMm: number; threadPort?: ThreadFitPort; availableStubTrimMm: number; alignedFace: boolean;
  saddle?: {headerOuterMm: number; endMm: number; offsetMm: number};
};

const dot = (a: Vec3, b: Vec3) => a.reduce((sum, v, i) => sum + v * b[i], 0);

export function measuredBranchEndpoints(station: Assembly): ElevationBranchEndpoint[] {
  const endpoints: ElevationBranchEndpoint[] = [];
  const components = new Map(station.components.map(c => [c.id, c]));
  for (const joint of station.lineJoints ?? []) {
    if (!joint.id.startsWith("line-end-collector-")) continue;
    const collector = components.get(joint.b.componentId), fitting = components.get(joint.a.componentId);
    const template = collector?.collector?.template;
    const branch = template?.branches.find(b => b.role === "branch" && b.portId === joint.b.portId);
    const face = fitting?.ports.find(p => p.id === joint.a.portId);
    if (!collector || !fitting || !template || !branch || !face?.axis || (branch.circuit !== 1 && branch.circuit !== 2)) continue;
    const axis = rotate(branch.axis, collector.rotation), opposite = rotate(face.axis, fitting.rotation);
    if (Math.abs(axis[2]) > 1e-5 || dot(axis, opposite) > -.99999) continue;
    const tip = branch.origin.map((v, i) => v + branch.endMm * branch.axis[i]) as Vec3;
    const span = subtract(worldPoint(fitting, face.point), worldPoint(collector, tip));
    if (Math.abs(span[0] * axis[1] - span[1] * axis[0]) > .1) continue;
    const current = collector.ports.find(p => p.id === branch.portId);
    const target = worldPoint(fitting,face.point).map((v,i) => v - opposite[i]*joint.overlap) as Vec3;
    endpoints.push({ circuit: branch.circuit, pumpId: branch.portId, side: template.side,
      horizontalMm: dot(span, axis), deltaZMm: span[2],
      ...(template.main && branch.blankLengthMm ? {saddle:{headerOuterMm:template.main.outerMm,endMm:branch.endMm,offsetMm:branch.origin[2]}} : {}),
      availableStubTrimMm: template.main ? Math.max(0, branch.endMm - template.main.outerMm / 2) : 0,
      alignedFace: !!current && Math.hypot(...subtract(worldPoint(collector,current.point),target)) <= .1,
      threadPort: face.connection === "threaded" ? { axis: opposite, connection: face.connection, plane: face.plane,
        dn: face.dn, gender: face.gender, thread: face.thread, threadDepthMm: face.threadDepthMm } : undefined });
  }
  return endpoints;
}

/** Use the ordinary pump poses and line lengths, before routing any elevation insertions. */
export function elevationBranchEndpoints(project: ProjectConfig, pumps: Pump[], lines: LineCatalog, profiles: ProfileCatalog = {version: 1, profiles: {}}) {
  const spec = project.entities["station-spec"] as SpecEntity;
  const measured = { ...project, entities: { ...project.entities, "station-spec": {
    ...spec, items: spec.items.filter(row => !row.elevationInsertion).map(row => row.elevationCollectorAdjustment
      ? {...row, elevationCollectorAdjustment:undefined} : row),
  } } };
  const batch = placeStationPumps(measured, pumps, profiles, lines, projectFrameSelection(measured, pumps));
  return measuredBranchEndpoints(buildStationLayout({...batch, measureBranches:true}));
}
