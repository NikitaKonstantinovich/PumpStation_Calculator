import { withEvaluationProgram } from "../engineering/runtime";
import { specificationExportBlob, specificationExportRows, type SpecificationExportFormat } from "../specification-export";
import { SPECIFICATION_GROUPS, type SpecificationData } from "./specification-nodes";
import { nodeSpecificationPresentation } from "./specification-notices";

export async function downloadSpecification(data: Pick<SpecificationData, "items" | "readiness" | "noticePolicy">, format: SpecificationExportFormat, filename = "Спецификация") {
  const rows = withEvaluationProgram({version:"node-specification-export-primitives", plans:{}, args:{}}, () =>
    specificationExportRows(data.items, SPECIFICATION_GROUPS, data.readiness, item => nodeSpecificationPresentation(item, data.noticePolicy)));
  const blob = await specificationExportBlob(rows, format), url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = filename + "." + format;
  try { anchor.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
