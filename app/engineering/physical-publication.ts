import { compilePublication, initialDocument } from "./templates";
import { currentPublication, type Publication } from "./runtime";
import { sameJson } from "../project-merge";

// Custom engineering expressions may read any project field. Only native
// operations and the reviewed factory wiring have the physical dependencies
// used by the frame and model. Check published plans once per immutable object.
const reviewed=new WeakMap<Publication,boolean>();
let factory:Publication | undefined;
export function reviewedPhysicalRules() {
  const rules=currentPublication();
  const known=reviewed.get(rules);
  if (known!==undefined) return known;
  const ids=Object.keys(rules.plans);
  if (ids.length) factory??=compilePublication(initialDocument(),"factory");
  const valid=ids.every(id=>sameJson(rules.plans[id],factory?.plans[id]) && sameJson(rules.args[id],factory?.args[id]));
  reviewed.set(rules,valid);
  return valid;
}
