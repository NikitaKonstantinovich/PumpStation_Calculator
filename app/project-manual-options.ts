import type { ProjectConfig, SettingsEntity, SpecEntity, SpecItem } from "./project-config";

export type ProjectManualOption = { id: string; name: string; price: number | null };
/** No row-count limit; the ID survives edits and duplicate names are allowed. */
export function normalizeProjectManualOptions(value: unknown): ProjectManualOption[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw Error("Прочие опции должны быть списком.");
  const ids = new Set<string>();
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error(`Прочая опция ${index + 1}: некорректная запись.`);
    const row = raw as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id || ids.has(row.id)) throw Error(`Прочая опция ${index + 1}: отсутствует или повторяется идентификатор.`);
    ids.add(row.id);
    return { id: row.id, name: typeof row.name === "string" ? row.name : "", price: typeof row.price === "number" && Number.isFinite(row.price) && row.price >= 0 ? row.price : null };
  });
}
export function applyProjectManualOptions(project: ProjectConfig): ProjectConfig {
  const settings = project.entities["station-settings"] as SettingsEntity, spec = project.entities["station-spec"] as SpecEntity;
  const rows: SpecItem[] = normalizeProjectManualOptions(settings.manualOptions).map((option, index) => {
    const notes = [...(!option.name.trim() ? ["Укажите название прочей опции."] : []), ...(option.price === null ? ["Укажите цену прочей опции."] : [])];
    return { position: `09.${String(index + 1).padStart(3, "0")}`, name: option.name.trim() || `Прочая опция ${index + 1}`, details: "Ручная опция проекта",
      section: "other", option: "projectOption", assemblyRole: `project-option:${option.id}`, generatedBy: "station", quantity: 1, unit: "шт.", price: option.price,
      description: "Название и цена заданы в настройках проекта.", status: notes.length ? "clarify" : "selected", technicalStatus: notes.length ? "incomplete" : "ready", technicalNotes: notes };
  });
  return { ...project, entities: { ...project.entities, "station-spec": { ...spec,
    items: [...spec.items.filter(item => item.option !== "projectOption" && !item.assemblyRole?.startsWith("project-option:")), ...rows] } } };
}
