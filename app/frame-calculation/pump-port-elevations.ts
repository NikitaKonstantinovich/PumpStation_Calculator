import type { CollectorType } from "../collector-calculations";
import type { CollectorCardState, CollectorsEntity } from "../collector-project";
import type { ComponentsDatabase } from "../component-database-types";
import type { InputEntity, ModelEntity, ProjectConfig, SettingsEntity, SpecEntity } from "../project-config";
import type { Pump } from "../pump-catalog";
import { resolvePumpSpatial } from "../model-editor/pump-spatial";
import { preparedPumpCadModel } from "../model-editor/prepared-pump-cad";
import { cdm15_6CadProfile } from "../model-editor/cdm15-6-cad";
import { crvPreparedProfile } from "../model-editor/crv-mounting";
import { onisMvCadProfile } from "../model-editor/onis-mv-cad";
import { positive, type Mounting } from "./types";

type Heights = Partial<Record<CollectorType, number>>;

/** Heights of real horizontal nozzle axes above the supporting face, in millimetres. */
export function pumpPortElevations(pump: Pump, mounting?: Pick<Mounting,"foundationPlate"> | null): Heights {
  const profile = crvPreparedProfile(pump) ?? cdm15_6CadProfile(pump) ??
    onisMvCadProfile(pump) ?? preparedPumpCadModel(pump)?.profile;
  const spatial = resolvePumpSpatial(pump, profile);
  const drawing = profile && !spatial.ports.some(p => p.id === "inlet" || p.id === "outlet") ? resolvePumpSpatial(pump) : spatial;
  const result: Heights = {};
  for (const [side, id] of [["suction", "inlet"], ["discharge", "outlet"]] as const) {
    const port = drawing.ports.find(p => p.id === id);
    if (!port?.axis || Math.abs(port.axis[0]) < .999 || drawing.info.coordinateSystem === "envelope-base") continue;
    // A missing lower Z bound in a partial drawing is filled with a display envelope in 3D.
    if (drawing.info.coordinateSystem === "inlet" && pump.spatialData?.boundsMm[2] === null) continue;
    const z = port.point[2] - drawing.bounds[2] + (mounting?.foundationPlate?.heightMm ?? 0);
    if (Number.isFinite(z) && z >= 0) result[side] = z;
  }
  return result;
}

function branchRise(card: CollectorCardState, components: ComponentsDatabase | undefined): number | undefined {
  if (!card.configuration?.eccentric) return 0;
  const pipe = (role: string) => {
    const id = card.calculation?.bom.find(item => item.role === role)?.componentId;
    return id ? components?.collectorCatalog?.components.find(item => item.id === id && (item.kind === "pipe" || item.kind === "threadEnd"))?.outerDiameter : undefined;
  };
  const primary = pipe("branch1-pipe"), secondary = pipe("branch2-extension") ?? pipe("branch2-pipe");
  return positive(primary) && positive(secondary) ? (primary - secondary) / 2 : undefined;
}

/** Positive means the secondary branch must descend from its collector towards the pump. */
export function offsetPumpSides(project: ProjectConfig, pumps: readonly Pump[], components?: ComponentsDatabase,
  seats?: readonly {mounting?: Mounting | null; liftMm?: number}[]): Heights {
  const settings = project.entities["station-settings"] as SettingsEntity;
  if (!(settings?.stationType === "combined" || settings?.stationType === "fire" && settings.jockeyPump)) return {};
  const collectors = project.entities["station-collectors"] as CollectorsEntity;
  const model = project.entities["station-model"] as ModelEntity | undefined;
  const frame = (project.entities["station-spec"] as SpecEntity | undefined)?.frameCalculation;
  const heights = ["system-input", "system-input-2"].map((key,i) => {
    const id = (project.entities[key] as InputEntity)?.selectedPumpId;
    const pump = pumps.find(p => p.id === id);
    if (!pump) return {};
    const circuit = i + 1;
    const placement = frame?.layout?.pumps.find(p => p.id === `pump-${circuit}-0` && p.equipmentId === id);
    const mounting = seats ? seats[i]?.mounting : placement ?? (pump.mounting?.frameV1 as Mounting | undefined);
    const fastener = seats ? undefined : frame?.channel?.hardwareGroups?.find(g => g.owner === `pump-${circuit}-0`)?.hardware ??
      frame?.parts.find(p => p.id === `frame/pump-${circuit}-bolts`)?.fastening;
    const lift = seats ? seats[i]?.liftMm ?? 0 : fastener?.supportLift ?? fastener?.head ?? 0;
    const base = pumpPortElevations(pump,mounting);
    return {suction:base.suction === undefined ? undefined : base.suction + lift,
      discharge:base.discharge === undefined ? undefined : base.discharge + lift};
  });
  const differences: Heights = {};
  for (const side of ["suction", "discharge"] as const) {
    const card = collectors?.[side], primary = heights[0][side], secondary = heights[1][side];
    if (!card?.configuration?.secondary || primary === undefined || secondary === undefined) continue;
    const mount = model?.editor?.assembly?.components.find(c => c.id === `collector-${side}`)?.collector?.template.mount;
    const rise = mount?.eccentricOffsetMm != null ? 0 : branchRise(card,components);
    if (rise === undefined) continue;
    const dz = primary + rise - secondary;
    if (Math.abs(dz) > .1) differences[side] = dz;
  }
  return differences;
}
