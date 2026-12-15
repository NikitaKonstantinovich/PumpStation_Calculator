import { reviewedPhysicalRules } from "../engineering/physical-publication";
import type { ToolContext, Values, View } from "./schema";
import type { FrameWork } from "../frame-calculation/project";
import { reuseWeighedFrame } from "../frame-calculation/project";
import { physicalProject, collectorValidity } from "../collector-physical-inputs";
import type { CollectorNodeResult } from "./collector-nodes";
import type { GeometryViewData } from "./geometry-nodes";
import type { GraphEquality } from "../graph-value";

import type { CollectorsEntity } from "../collector-project";
import type { ProjectConfig } from "../project-config";

export function clockInputs(operation:string | undefined, v:Values) {
  let cards:Partial<CollectorsEntity> | undefined;
  if (operation==="collector.resolve") cards=v.state as CollectorsEntity;
  else if (operation==="collector.result") cards=(v.resolved as CollectorNodeResult | undefined)?.entity;
  else if (operation?.startsWith("frame.") || operation==="spec.masses" || operation==="ui.stationGeometry") {
    const work=v.work as {work?:{next?:ProjectConfig};next?:ProjectConfig} | undefined;
    const project=work?.work?.next ?? work?.next ?? ((v.result??v.data) as {project?:ProjectConfig} | undefined)?.project;
    cards=project?.entities?.["station-collectors"] as CollectorsEntity | undefined;
  }
  return cards ? collectorValidity(cards) : undefined;
}
type Same = GraphEquality["same"];
// The actual weighing operation consumes next, resources, physical parts and
// the placed frame. original and commercial fields are carried to later nodes.
function massInputs(work:FrameWork) {
  return { ...work, work:{project:physicalProject(work.work.next), resources:work.work.resources},
    base:work.base.map(p=>p.massRole === "suctionCollector" || p.massRole === "dischargeCollector" ? {...p,unitPriceRub:undefined} : p),
    result:{...work.result,sourceFingerprint:undefined} };
}
function collectorInputs(resolved:CollectorNodeResult | null) {
  return [resolved?.catalog,resolved?.entity.suction.configuration,resolved?.entity.discharge.configuration];
}
/** Special input slices of native operations. Unknown extensions have no slice. */
export function reusePorts(operation:string, before:Values, after:Values, output:Values, same:Same):Values | undefined {
  if (operation === "collector.calculate" && same(collectorInputs(before.resolved as CollectorNodeResult),collectorInputs(after.resolved as CollectorNodeResult))) return output;
  const stages=["frame.construction","frame.layout","frame.catalog","frame.fasteners","frame.loads","frame.mass"];
  if (stages.includes(operation) && before.work && after.work && output.value) {
    const prev=before.work as FrameWork, next=after.work as FrameWork;
    if (reviewedPhysicalRules() && same(massInputs(prev),massInputs(next))) {
      const out=output.value as FrameWork;
      if (operation==="frame.mass") return {value:reuseWeighedFrame(next,prev,out)};
      if (out.work===prev.work && out.base===prev.base) {
        let sourceFingerprint=next.result.sourceFingerprint;
        if (out.result.sourceFingerprint!==prev.result.sourceFingerprint) {
          const extension:unknown=JSON.parse(out.result.sourceFingerprint);
          if (!Array.isArray(extension) || extension[0]!==prev.result.sourceFingerprint) return;
          sourceFingerprint=JSON.stringify([sourceFingerprint,...extension.slice(1)]);
        }
        return {value:{...out,work:next.work,base:next.base,result:{...out.result,sourceFingerprint}}};
      }
    }
  }
  if (operation === "spec.masses") {
    const a=before.result as import("./specification-nodes").SpecificationResult | undefined;
    const b=after.result as typeof a;
    if (a?.project && b?.project && same(a.resources,b.resources) && same(physicalProject(a.project),physicalProject(b.project))) return output;
  }
  if (operation === "ui.stationGeometry" && before.enabled === after.enabled && same(before.binding,after.binding)) {
    const a=before.data as GeometryViewData | undefined, b=after.data as GeometryViewData | undefined, view=output.value as View;
    if (a?.project && b?.project && view.geometry && same(physicalProject(a.project),physicalProject(b.project))) {
      return {value:{...view,geometry:{...view.geometry,project:b.project,pumps:b.pumps}}};
    }
  }
}
export function contextMatches(operation:string, a:ToolContext, b:ToolContext, same:Same) {
  if ((operation === "spec.stationResults" || operation === "source") && a.projectName !== b.projectName) return false;
  if (a.role !== b.role || a.algorithmVersion !== b.algorithmVersion || !same(a.defaults,b.defaults) || !same(a.resources,b.resources)) return false;
  return operation !== "source" && operation !== "parameter" || same(a.values,b.values) && same(a.stored,b.stored);
}
