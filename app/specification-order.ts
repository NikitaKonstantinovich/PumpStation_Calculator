import type { SpecItem, SpecSection } from "./project-config";

export const specificationSection = (item: SpecItem): SpecSection => item.section ??
  (item.option === "primaryPump" || item.option === "secondaryPump" ? "pump" : item.option === "controlCabinet" ? "control" :
    item.generatedBy === "suction-line" ? "suction" : "discharge");
const order: Record<SpecSection, [number, number]> = {
  pump: [1, 0], control: [2, 0], frame: [3, 0], suction: [4, 0], discharge: [4, 1],
  electrical: [5, 0], labor: [6, 0], markup: [7, 0], other: [8, 0],
};
/** Display/export numbering does not rewrite saved component identities. */
export function numberSpecificationItems(items: SpecItem[]): SpecItem[] {
  const counts = new Map<number, number>();
  return items.map((item, index) => ({ item, index, order: order[specificationSection(item)] }))
    .sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.index - b.index)
    .map(({ item, order: [group] }) => {
      const position = (counts.get(group) ?? 0) + 1; counts.set(group, position);
      return { ...item, position: `${String(group).padStart(2, "0")}.${String(position).padStart(3, "0")}` };
    });
}
