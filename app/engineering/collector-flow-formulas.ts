import { compileExpression } from "./expression";
import { executableSlice } from "./engine";
import type { Document } from "./schema";
import type { Publication } from "./runtime";

export const collectorFlowFormulas = {
  flow: "if(!finite(q1) || q1 <= 0, null, if(both,if(!finite(q2) || q2 <= 0,null,if(sum,q1+q2,max(q1,q2))),q1))",
  label: 'if(both,mode,"Расчёт по первому контуру")',
};
const former = {
  flow: "if(!finite(q1) || q1 <= 0, null, if(if(fireSuction,sum,both),if(!finite(q2) || q2 <= 0,null,if(sum,q1+q2,max(q1,q2))),q1))",
  label: 'if(fireSuction,if(sum,"Оба контура одновременно","Только пожарный контур"),if(both,mode,"Расчёт по первому контуру"))',
};

// Existing drafts and publications contain the factory formulas themselves.
// Upgrade only the stock pair so an engineer's custom rules stay effective.
export function upgradeCollectorFlowDocument(doc: Document): Document {
  const type = doc.types.find(t => t.id === "logic.collectorFlow.combine");
  if (!type || type.formulas.flow !== former.flow || type.formulas.label !== former.label) return doc;
  return { ...doc, types: doc.types.map(t => t === type ? { ...t, formulas: { ...t.formulas, ...collectorFlowFormulas } } : t) };
}
export function upgradeCollectorFlowProgram(program: Publication): Publication {
  const plan = program.plans.collectorFlow;
  const step = plan?.steps.find(s => s.id === "combine");
  if (!step) return program;
  const names = new Set(["q1", "q2", "fireSuction", "both", "sum", "mode"]);
  if (!step.fields.some(field => field.key === "fireSuction")) return program;
  for (const key of ["flow", "label"] as const) {
    if (JSON.stringify(step.expressions[key]) !== JSON.stringify(compileExpression(former[key], names))) return program;
  }
  const expressions = { ...step.expressions, flow: compileExpression(collectorFlowFormulas.flow, names), label: compileExpression(collectorFlowFormulas.label, names) };
  const updated = executableSlice({ ...plan, steps: plan.steps.map(s => s === step ? { ...s, expressions } : s) });
  return { ...program, plans: { ...program.plans, collectorFlow: updated } };
}
