import type { ProjectConfig } from "../project-config";
import type { Pump } from "../pump-catalog";
import { GraphEquality } from "../graph-value";
import type { CollectorsEntity } from "../collector-project";
import { physicalProject, collectorValidity } from "../collector-physical-inputs";
import { currentPublication, type Publication } from "../engineering/runtime";
import { reviewedPhysicalRules } from "../engineering/physical-publication";
import { buildAssembly, sourceFingerprint, type ProfileCatalog, type Assembly } from "./model";
import type { LineCatalog } from "./line-types";

type Prepared = {project:ProjectConfig; pumps:Pump[]; profiles:ProfileCatalog; lines:LineCatalog | undefined; publication:Publication; validity:string; assembly:Assembly};
/** One model window owns one committed assembly. Preserve every current field
 * exported in the model fingerprint even when its physical mesh is unchanged. */
export function prepareAssembly(project:ProjectConfig,pumps:Pump[],profiles:ProfileCatalog,lines?:LineCatalog,previous?:Prepared):Prepared {
  const publication=currentPublication(), same=new GraphEquality().same;
  const validity=collectorValidity(project.entities["station-collectors"] as CollectorsEntity | undefined);
  let assembly:Assembly;
  if (previous && previous.project.project.id===project.project.id && previous.publication===publication && previous.validity===validity &&
      same(previous.pumps,pumps) && same(previous.profiles,profiles) && same(previous.lines,lines) &&
      (same(previous.project,project) || reviewedPhysicalRules() && same(physicalProject(previous.project),physicalProject(project)))) {
    const fingerprint=same(previous.project,project) ? previous.assembly.sourceFingerprint : sourceFingerprint(project);
    assembly=previous.assembly.sourceFingerprint===fingerprint ? previous.assembly : {...previous.assembly,sourceFingerprint:fingerprint};
  } else assembly=buildAssembly(project,pumps,profiles,lines);
  return {project,pumps,profiles,lines,publication,validity,assembly};
}
