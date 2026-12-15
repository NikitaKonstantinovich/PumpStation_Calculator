import { assemblyBounds, type Assembly, type Bounds, type Component, type Port } from "./model";
import { crvLibraryMountings, crvMounting, crvMountingNotes, crvPorts } from "./crv-mounting";
import { reviewedOnisLibraryPorts } from "./onis-flow";
import { preparedPumpCadEntries, preparedPumpCadNote } from "./prepared-pump-cad";

export type LibraryModel = {
  id: string; name: string; source: string; sources: string[]; categories: string[];
  sourceHash: string; units: "mm"; status: "ready" | "pending" | "error";
  bounds?: Bounds; meshUrl?: string; bytes?: number; ports: Port[]; warnings: string[]; error?: string;
  searchTerms?: string[];
};
export type ModelLibrary = { version: 1; models: LibraryModel[] };
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const libraryMesh = (url: unknown, hash: string) => /^[a-f0-9]{64}$/.test(hash) &&
  (url === `/model-assets/model-${hash}-v1.stl` || url === `/model-assets/model-${hash}-v2.stl`);
const validBounds = (value: unknown): value is Bounds => Array.isArray(value) && value.length === 6 && value.every(n => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 1e7) && [0, 1, 2].every(i => value[i + 3] > value[i]);

/** Public metadata is still validated before a URL or dimensions enter a project. */
export function parseModelLibrary(raw: unknown): ModelLibrary {
  const data = object(raw);
  if (data.version !== 1 || !Array.isArray(data.models) || data.models.length > 50000) throw new Error("Неизвестный формат библиотеки моделей");
  const ids = new Set<string>();
  const models = data.models.map(raw => {
    const row = object(raw);
    if (typeof row.id !== "string" || !/^[a-f0-9]{64}$/.test(row.id) || ids.has(row.id) || row.sourceHash !== row.id || row.units !== "mm"
      || typeof row.name !== "string" || typeof row.source !== "string" || !["ready", "pending", "error"].includes(String(row.status))) throw new Error("Некорректная запись библиотеки моделей");
    ids.add(row.id);
    if (row.status === "ready" && (!validBounds(row.bounds) || !libraryMesh(row.meshUrl, row.id))) throw new Error(`Некорректная готовая модель: ${row.name}`);
    const crv = row.status === "ready" ? crvMounting(row.id) : undefined;
    const ports = crv ? crvPorts(crv) : row.status==="ready" && validBounds(row.bounds) ? reviewedOnisLibraryPorts(row.id,row.source,row.bounds) : [];
    const warnings = crv ? crvMountingNotes(crv) : strings(row.warnings).filter(w => !ports.length || !w.startsWith("Направление потока MV не подтверждено"));
    return { id: row.id, name: row.name, source: row.source, sources: strings(row.sources), categories: strings(row.categories), sourceHash: row.id, units: "mm" as const,
      status: row.status as LibraryModel["status"], bounds: validBounds(row.bounds) ? row.bounds : undefined, meshUrl: typeof row.meshUrl === "string" && row.status === "ready" ? row.meshUrl : undefined,
      bytes: typeof row.bytes === "number" && Number.isFinite(row.bytes) && row.bytes > 0 ? row.bytes : undefined,
      ports, warnings, error: typeof row.error === "string" ? row.error : undefined };
  });
  return { version: 1, models };
}

export function filterLibrary(models: LibraryModel[], search: string, category: string, status: string) {
  const words = search.toLocaleLowerCase("ru").trim().split(/\s+/).filter(Boolean);
  return models.filter(model => (!category || model.categories.includes(category)) && (!status || model.status === status)
    && words.every(word => `${model.name} ${model.sources.join(" ")} ${model.categories.join(" ")} ${model.searchTerms?.join(" ") ?? ""}`.toLocaleLowerCase("ru").includes(word)));
}

export function mergePreparedPumpLibrary(library: ModelLibrary): ModelLibrary {
  const models = new Map(library.models.map(model => [model.sourceHash, model]));
  const pinned = new Set(library.models.filter(model => model.status === "ready").map(model => model.sourceHash));
  const unique = (values: string[]) => [...new Set(values)];
  for (const entry of preparedPumpCadEntries()) {
    const profile = entry.profile;
    if (!validBounds(profile.bounds) || !profile.meshUrl) continue;
    const existing = models.get(profile.sourceHash);
    const name = `${entry.manufacturer} ${entry.model}`;
    const searchTerms = unique([...(existing?.searchTerms ?? []), ...[name, entry.execution, entry.displayArticle, entry.article].filter((value): value is string => !!value)]);
    const categories = unique([...(existing?.categories ?? []), "Насосы", `${entry.manufacturer} ${entry.series}`]);
    const sources = unique([...(existing?.sources ?? []), profile.source]);
    const warnings = unique([...(existing?.warnings ?? []), preparedPumpCadNote(entry.scope), ...profile.warnings]);
    if (existing?.status === "ready") {
      // A source shared by multiple executions exposes only ports common to all of them.
      const sameDatum = existing.bounds?.every((value, i) => Math.abs(value - profile.bounds[i]) < .05);
      const measuredMv = sameDatum && entry.manufacturer === "ONIS" && entry.series === "MV" && !existing.ports.length;
      const measuredInline = sameDatum && ["inline_measured_faces", "inline_drawing_matched_faces"].includes(profile.mapping) &&
        existing.ports.every(port => port.provisional && ["port-a", "port-b"].includes(port.id));
      const ports = measuredInline || measuredMv ? profile.ports : pinned.has(profile.sourceHash) ? existing.ports :
        existing.ports.filter(port => profile.ports.some(candidate => port.id === candidate.id &&
          JSON.stringify([port.point, port.axis, port.provisional]) === JSON.stringify([candidate.point, candidate.axis, candidate.provisional])));
      models.set(profile.sourceHash, { ...existing, searchTerms, categories, sources, warnings, ports });
      continue;
    }
    models.set(profile.sourceHash, { id: profile.sourceHash, sourceHash: profile.sourceHash, name: existing?.name ?? name,
      source: profile.source, sources, categories, searchTerms, units: "mm", status: "ready", bounds: profile.bounds,
      meshUrl: profile.meshUrl, ports: profile.ports, warnings });
  }
  for (const row of crvLibraryMountings()) {
    if (models.get(row.hash)?.status === "ready") continue;
    models.set(row.hash, { id: row.hash, sourceHash: row.hash, name: row.name, source: row.source, sources: [row.source],
      categories: ["Насосы", "VANDJORD CRV"], searchTerms: row.article ? [row.article] : [],
      units: "mm", status: "ready", bounds: row.bounds, meshUrl: `/model-assets/model-${row.hash}-v1.stl`,
      ports: crvPorts(row), warnings: crvMountingNotes(row) });
  }
  return { version: 1, models: [...models.values()] };
}

export function addLibraryModel(assembly: Assembly, model: LibraryModel, id: string): Assembly {
  if (assembly.components.length >= 500) throw new Error("В сборке уже 500 компонентов");
  if (!id || assembly.components.some(c => c.id === id)) throw new Error("Компонент с таким ID уже существует");
  if (model.status !== "ready" || !validBounds(model.bounds) || !libraryMesh(model.meshUrl, model.sourceHash)) throw new Error("Браузерная модель ещё не готова");
  const bounds: Bounds = [...model.bounds], occupied = assemblyBounds(assembly);
  const component: Component = {
    id, name: model.name, kind: "equipment", sourceKey: "manual",
    sourceNote: `Геометрия CAD, мм. Исходная ориентация сохранена. ${model.warnings.join(". ")}. Ручная компоновка; спецификация не изменяется`,
    cadSource: { path: model.source, hash: model.sourceHash }, bounds, meshUrl: model.meshUrl,
    position: [(occupied ? occupied[3] + 100 : 0) - bounds[0], -bounds[1], -bounds[2]], rotation: [0, 0, 0],
    hidden: false, opacity: 1, locked: false, ports: structuredClone(model.ports),
    parameters: { length: bounds[3] - bounds[0], width: bounds[4] - bounds[1], height: bounds[5] - bounds[2], diameter: 50, routeOffset: 0 },
  };
  return { ...assembly, components: [...assembly.components, component] };
}
