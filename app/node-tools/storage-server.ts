import { workspaceStationName } from "./project-name";
import { accepts } from "../engineering/schema";
import { db } from "../auth-server";
import { compileTools, runTests } from "./compiler";
import { initialTools } from "./factory";
import { baseEqual, baseSnapshot, velocityRulesFor, type AppliedBaseValues } from "../base-values";
import { frameBaseValues } from "../frame-base-values";
import { laborBaseValues } from "../labor-base-values";
import { electricalBaseValues } from "../electrical-base-values";
import { currentBasePublication, resolveBaseVersions } from "../base-values-server";
import { defaultProjectSettings } from "../default-settings";
import { evaluatePlan, evaluateProduct, productEvaluator, canEditParameter } from "./runtime";
import type { WorkspacePass } from "./incremental-workspace";
import { publishedProgram } from "./product-execution";
import { deriveTools } from "./product";
import { renameFrameDocument, renameFrameProgram } from "./frame-title";
import { questionnaireDocument } from "./questionnaire";
import { electricalKitDraft, stationPublicationDocument } from "./specification-work-tool";
import { stationResultsDocument } from "./station-results-tool";
import { secondaryOrientationDocument } from "./secondary-pump-orientation";
import { productContexts, ownBindings, usesCatalog, invalidSelections, invalidateInactiveSelections } from "./product-state";
import { catalogSnapshot, catalogVersion } from "./catalog-server";
import { stationCatalogSnapshot } from "./station-catalog-server";
import { usesStationCatalog } from "./station-catalog";
import { verificationFlangeRows } from "../flange-verification";
import type { AssemblyComponent } from "../suction-catalog";
import { validateCollectorStateEdit } from "./collector-validation";
import { verifyCollectorStateRecords } from "./collector-state-server";
import type { ToolContext, ToolDocument, ToolProgram, Values, WorkspaceData } from "./schema";
import { isUserRole, type UserRole } from "../user-types";
import { ToolError } from "./errors";
export { ToolError } from "./errors";
import { DEFAULT_ALGORITHM, algorithmForProject } from "./algorithm-schema";
import { ensureAlgorithmLibrary, ensureStationResultsVersion, algorithmRow, algorithmInfo, algorithmHistory, algorithmSnapshot, algorithmDocument, checkRevision, saveAlgorithmDraft, saveAlgorithmVersion, restoreAlgorithm } from "./algorithm-store-server";
const FACTORY = "node-tools-v1";
const compiledCaches = new WeakMap<ReturnType<typeof db>, Map<string, Promise<ToolProgram>>>();
async function stateRow() {
  const row = await db().prepare("SELECT revision,active,draft IS NOT NULL AS has_draft FROM node_tool_state WHERE id=1").first<{
    revision: number;
    active: string | null;
    has_draft: number;
  }>();
  if (!row) throw new ToolError("Примените миграцию 0017_node_tools.sql", 503);
  return row;
}
async function seed() {
  const row = await stateRow();
  if (row.revision === 0 && !row.active && !row.has_draft) {
    const base = await currentBasePublication();
    const doc = initialTools(Object.keys(base.values.financial.discounts).filter(k => /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(k))),
      program = compileTools(doc, FACTORY);
    await db().batch([db().prepare("INSERT OR IGNORE INTO node_tool_versions(id,document,program,author) VALUES(?,?,?,?)").bind(FACTORY, JSON.stringify(doc), JSON.stringify(program), "Заводской инструмент"), db().prepare("UPDATE node_tool_state SET active=? WHERE id=1 AND revision=0 AND active IS NULL AND draft IS NULL").bind(FACTORY)]);
  }
}
export async function initializeAlgorithms() { await seed(); await ensureAlgorithmLibrary(); await ensureStationResultsVersion(); }
export async function toolState(algorithmId = DEFAULT_ALGORITHM) {
  await initializeAlgorithms();
  const row = await algorithmRow(algorithmId), versions = await algorithmHistory(algorithmId);
  const saved = row.draft ?? await algorithmDocument(algorithmId,row.active);
  const document = JSON.parse(saved) as ToolDocument;
  renameFrameDocument(document);
  const questionnaire = algorithmId === DEFAULT_ALGORITHM ? questionnaireDocument(document) : document;
  const draft = algorithmId === DEFAULT_ALGORITHM ? stationResultsDocument(electricalKitDraft(questionnaire)) : questionnaire;
  return { revision:row.revision, active:row.active, draft, versions,
    algorithmId, name:row.name, connected:!!row.connected, hasDraft:!!row.draft_dirty || draft !== questionnaire };
}
export async function toolProgram(version?: string | null, algorithmId = DEFAULT_ALGORITHM, allowDisconnected = true): Promise<ToolProgram> {
  await initializeAlgorithms();
  const state = await algorithmInfo(algorithmId);
  if (!allowDisconnected && !state.connected) throw new ToolError("Продукт отключён администратором. Проекты и введённые данные сохранены.",403);
  const id = version || state.active;
  const database = db();
  let compiledCache = compiledCaches.get(database);
  if (!compiledCache) {
    compiledCache = new Map();
    compiledCaches.set(database, compiledCache);
  }
  const key = JSON.stringify([algorithmId,id]), cached = compiledCache.get(key);
  if (cached) return cached;
  const loading = (async () => {
    const saved = await algorithmSnapshot(algorithmId,id);
    const original = JSON.parse(saved.document) as ToolDocument;
    const document = algorithmId === DEFAULT_ALGORITHM ? stationPublicationDocument(original) : secondaryOrientationDocument(original);
    const program = {...(document !== original ? compileTools(document,id) : JSON.parse(saved.program) as ToolProgram), algorithmId};
    renameFrameProgram(program);
    return publishedProgram(program);
  })();
  if (compiledCache.size >= 20) compiledCache.delete(compiledCache.keys().next().value!);
  compiledCache.set(key, loading);
  try { return await loading; }
  catch (error) {
    if (compiledCache.get(key) === loading) compiledCache.delete(key);
    throw error;
  }
}
export function defaultsFrom(applied: AppliedBaseValues): Values & {baseValues: AppliedBaseValues} {
  const settings = defaultProjectSettings(applied);
  return {
    ...settings,
    cabinetSize: "standard",
    membraneTankVolume: String(settings.membraneTankVolume),
    ...Object.fromEntries(Object.entries(settings.manufacturerDiscounts).map(([k, v]) => ["discount_" + k, v])),
    baseValues: applied
  };
}
export async function toolDefaults(versions?: Record<string, string>) {
  const applied = versions ? await resolveBaseVersions(versions as AppliedBaseValues["versions"]) : await currentBasePublication().then(p => baseSnapshot(p.id, p.values));
  return {
    defaults: defaultsFrom(applied),
    baseVersions: applied.versions
  };
}
export async function refreshToolStationCatalog(program: ToolProgram, current: AppliedBaseValues, sources: Record<string, string>) {
  if (!usesStationCatalog(program)) throw new ToolError("В продукте не подключены справочники комплектации.");
  const publication = await currentBasePublication();
  const changed = (["collectors", "valves"] as const).some(target =>
    !baseEqual(velocityRulesFor(current.values, target), velocityRulesFor(publication.values, target))
  );
  let applied = changed ? {
    versions: { ...current.versions, velocity: publication.id },
    values: { ...current.values, velocity: publication.values.velocity }
  } : current;
  const preferences = (values: AppliedBaseValues["values"]) => ({...values.preferences, frame: frameBaseValues(values.preferences.frame),labor:laborBaseValues(values.preferences.labor), electrical: electricalBaseValues(values.preferences.electrical)});
  if (!baseEqual(preferences(current.values), preferences(publication.values))) applied = {
    versions: {...applied.versions, preferences: publication.id},
    values: {...applied.values, preferences: publication.values.preferences}
  };
  const nextSources = { ...sources };
  delete nextSources.station_catalog;
  const resourceData = await toolResources(program, nextSources, applied.versions);
  return { ...resourceData, defaults: defaultsFrom(applied), baseVersions: applied.versions };
}
export async function toolCommand(body: {
  action: string;
  algorithmId?: string;
  discardDraft?: boolean;
  revision: number;
  document?: ToolDocument;
  version?: string;
  tool?: string;
  values?: Values;
  role?: UserRole;
  contexts?: Record<string, Values>;
  sourceVersions?: Record<string, string>;
}, author: string) {
  await initializeAlgorithms();
  const algorithmId = body.algorithmId ?? DEFAULT_ALGORITHM, state = await algorithmRow(algorithmId);
  checkRevision(state,body.revision);
  if (body.action === "rollback") {
    await restoreAlgorithm(algorithmId,body.revision,body.version ?? "",author,body.discardDraft);
    return toolState(algorithmId);
  }
  if (!["save", "test", "publish", "restore-preserve"].includes(body.action) || !body.document) throw new ToolError("Некорректная команда");
  const doc = body.document,
    program = compileTools(doc, "draft", body.action !== "save");
  if (body.action === "save") {
    await saveAlgorithmDraft(algorithmId,body.revision,doc);
    return toolState(algorithmId);
  }
  if (body.role != null && !isUserRole(body.role)) throw new ToolError("Неизвестная роль тестовой симуляции");
  const sourceData = await toolDefaults();
  const context: ToolContext = {
    values: body.values ?? {},
    defaults: sourceData.defaults,
    role: body.role ?? "pro"
  };
  const catalogData = await toolResources(program, body.sourceVersions, sourceData.baseVersions);
  context.resources = catalogData.resources;
  const contexts = Object.fromEntries(program.tools.map(t => [t.id, {
    ...context,
    values: body.contexts?.[t.id] ?? (t.id === (body.tool ?? program.tools.find(t => t.enabled !== false)?.id) ? context.values : {})
  }]));
  if (body.action === "test") {
    const tool = deriveTools(doc).find(t => t.id === (body.tool ?? program.tools.find(t => t.enabled !== false)?.id));
    if (!tool) throw new ToolError("Инструмент не выбран");
    const result = program.product ? evaluateProduct(program, tool.id, contexts) : evaluatePlan(program.plans[tool.id], context);
    return {
      result,
      dataset: {
        version: "draft",
        revision: state.revision,
        role: context.role,
        simulatedRole: true,
        sourceVersions: {
          ...sourceData.baseVersions,
          ...catalogData.sourceVersions
        },
        values: context.values
      },
      tests: runTests(doc, context),
      writes: [{
        source: "workspace2",
        command: "save",
        values: context.values,
        dryRun: true
      }]
    };
  }
  {
    const tests = runTests(doc, context),
      failed = tests.filter(t => !t.passed);
    if (failed.length) throw new ToolError("Проверки публикации · " + failed.map(t => t.name + ": " + t.message).join("; "));
    for (const tool of deriveTools(doc).filter(t => t.enabled !== false)) {
      const example = tool.tests[0];
      const trialContext = {
        ...context,
        values: example?.values ?? {},
        role: example?.role ?? "pro" as const
      };
      const result = program.product ? evaluateProduct(program, tool.id, {
        ...contexts,
        [tool.id]: trialContext
      }) : evaluatePlan(program.plans[tool.id], trialContext);
      if (result.view?.kind !== "form") throw new ToolError(tool.name + " · выход интерфейса должен быть формой");
    }
    if(body.action==="restore-preserve")await restoreAlgorithm(algorithmId,body.revision,body.version??"",author,false,{document:doc,program});
    else await saveAlgorithmVersion(algorithmId,body.revision,doc,program,author);
  }
  return toolState(algorithmId);
}
export async function toolResources(program: ToolProgram, versions?: Record<string, string>, baseVersions?: Record<string, string>, flangeSnapshots?: WeakMap<AssemblyComponent[], AssemblyComponent[]>, previous?: ToolContext["resources"]): Promise<{
  resources?: ToolContext["resources"];
  sourceVersions: Record<string, string>;
}> {
  const resources: NonNullable<ToolContext["resources"]> = {}, sourceVersions = {...versions};
  const [pump, station] = await Promise.all([
    usesCatalog(program) ? catalogSnapshot(versions?.pump_catalog_v2,previous?.pump_catalog_v2) : undefined,
    usesStationCatalog(program) ? stationCatalogSnapshot(versions?.station_catalog, baseVersions) : undefined
  ]);
  if(pump){resources.pump_catalog_v2=pump;sourceVersions.pump_catalog_v2=pump.id;}
  if (station) {
    resources.station_catalog = flangeSnapshots ? { ...station, components: {
      ...station.components, items: verificationFlangeRows(station.components.items, flangeSnapshots),
    } } : station;
    sourceVersions.station_catalog = station.id;
  }
  return { resources, sourceVersions };
}

/** Resolve missing pins without reading pinned snapshots or returning their contents. */
export async function toolSourceVersions(program: ToolProgram, versions: Record<string, string>, baseVersions: Record<string, string>): Promise<Record<string, string>> {
  const [pump, station] = await Promise.all([
    !versions.pump_catalog_v2 && usesCatalog(program) ? catalogVersion() : undefined,
    !versions.station_catalog && usesStationCatalog(program) ? stationCatalogSnapshot(undefined, baseVersions).then(snapshot => snapshot.id) : undefined
  ]);
  return {
    ...versions,
    ...(pump ? {pump_catalog_v2:pump} : {}),
    ...(station ? {station_catalog:station} : {})
  };
}
async function checkValues(id: string, saved: import("./schema").SavedTool, result: import("./schema").Evaluation, defaults: Values, prior: WorkspaceData | undefined, role: UserRole, plan: ToolProgram["plans"][string]) {
  const bindings = ownBindings(result, id),
    previous = prior?.tools[id]?.values;
  // A project may be saved before all calculation inputs have been entered.
  const errors = result.issues.filter(i => i.severity === "error" && i.code !== "calculation-input");
  if (errors.length) throw new ToolError(errors.map(i => i.message).join("; "));
  const selectionProblems = invalidSelections(result, id, saved.values, previous, plan);
  if (selectionProblems.length) throw new ToolError(selectionProblems.join("; "), 403);
  for (const binding of bindings) if (binding.field.meaning === "collectorState") {
    const denied = validateCollectorStateEdit(saved.values[binding.key], previous?.[binding.key] ?? binding.field.initial, role);
    if (denied) throw new ToolError(denied, 403);
    const errors = await verifyCollectorStateRecords(saved.values[binding.key]);
    if (errors.length) throw new ToolError(errors.join("; "), 409);
  }
  for (const b of bindings) if ((b.mode ?? "user") === "user" && !canEditParameter(role, b.permission) && previous && Object.hasOwn(previous, b.key) && JSON.stringify(b.value) !== JSON.stringify(previous[b.key])) throw new ToolError("Редактирование параметра недоступно · " + b.field.name, 403);
  for (const [key, value] of Object.entries(saved.values)) {
    const b = bindings.find(b => b.key === key);
    if (!b) throw new ToolError("Неизвестный параметр " + key);
    if (b.mode && b.mode !== "user") throw new ToolError("Запись параметра недоступна для источника «" + b.origin + "» · " + b.field.name + ". Примените миграцию версии.", 403);
    if (!accepts({
      ...b.field,
      required: false
    }, value)) throw new ToolError("Неверный тип или диапазон · " + b.field.name);
    const allowed = previous && Object.hasOwn(previous, key) ? previous[key] : Object.hasOwn(defaults, key) ? defaults[key] : b.field.initial;
    if (!canEditParameter(role, b.permission) && JSON.stringify(value) !== JSON.stringify(allowed)) throw new ToolError("Редактирование параметра недоступно · " + b.field.name, 403);
  }
}
export async function verifyWorkspace(next: WorkspaceData | undefined, prior: WorkspaceData | undefined, role: UserRole, pass?: WorkspacePass) {
  if (!next) {
    if (prior && role !== "admin") throw new ToolError("Удаление сохранённого состояния инструментов недоступно", 403);
    return;
  }
  const algorithmId = algorithmForProject(next);
  if(prior && algorithmForProject(prior)!==algorithmId)throw new ToolError("Нельзя изменить продукт существующего проекта. Создайте отдельный проект.",409);
  next.algorithmId=algorithmId;
  const flangeSnapshots = new WeakMap<AssemblyComponent[], AssemblyComponent[]>();
  if (next.product) {
    const program = await toolProgram(next.product.version,algorithmId);
    next.product.algorithmId = algorithmId;
    if (!program.product) throw new ToolError("Выбрана публикация без общего графа продукта");
    const previous = pass?.inputs(program,role,next.product);
    const base = await toolDefaults(next.product.baseVersions),
      sources = await toolResources(program, next.product.sourceVersions, next.product.baseVersions, flangeSnapshots,previous?.resources);
    const before = productContexts(program, next, base.defaults, role, sources.resources);
    let evaluate = productEvaluator(program, before, previous?.nodes);
    const normalized = invalidateInactiveSelections(program, next, base.defaults, role, sources.resources, undefined, before, evaluate);
    if (normalized !== next) {
      next.tools = normalized.tools;
      evaluate = productEvaluator(program, productContexts(program, next, base.defaults, role, sources.resources), previous?.nodes);
    }
    if (usesCatalog(program) && !next.product.sourceVersions?.pump_catalog_v2) throw new ToolError("Закрепите снимок нового каталога");
    if (usesStationCatalog(program) && !next.product.sourceVersions?.station_catalog) throw new ToolError("Закрепите справочники комплектации");
    for (const tool of program.tools.filter(t => t.enabled !== false)) {
      const saved = next.tools[tool.id];
      if (!saved) throw new ToolError("Отсутствует состояние инструмента · " + tool.name);
      if (saved.version !== program.version || JSON.stringify(saved.baseVersions) !== JSON.stringify(next.product.baseVersions) || JSON.stringify(saved.sourceVersions ?? {}) !== JSON.stringify(next.product.sourceVersions ?? {})) throw new ToolError("Связанные инструменты должны использовать единую версию продукта и источников", 409);
      await checkValues(tool.id, saved, evaluate(tool.id), base.defaults, prior, role, program.plans[tool.id]);
    }
    for (const [id, saved] of Object.entries(next.tools)) if (!program.tools.some(t => t.id === id && t.enabled !== false) && JSON.stringify(saved) !== JSON.stringify(prior?.tools[id])) throw new ToolError("Архив отключённого инструмента доступен только для чтения · " + id, 403);
    for (const id of Object.keys(prior?.tools ?? {})) if (!next.tools[id]) throw new ToolError("Архив инструмента должен сохраняться в проекте · " + id, 403);
    const identity=workspaceStationName(program, next, sources.resources, evaluate);
    pass?.finish(program,role,next.product,evaluate.snapshot(),sources.resources);
    return identity;
  }
  for (const [id, saved] of Object.entries(next.tools)) {
    const program = await toolProgram(saved.version,algorithmId);
    if (program.product) throw new ToolError("Примените согласованную версию продукта целиком", 409);
    const plan = program.plans[id];
    if (!plan) throw new ToolError("Инструмент отсутствует в выбранной публикации");
    const base = await toolDefaults(saved.baseVersions),
      sources = await toolResources(program, saved.sourceVersions, saved.baseVersions, flangeSnapshots);
    await checkValues(id, saved, evaluatePlan(plan, {
      values: saved.values,
      defaults: base.defaults,
      role,
      resources: sources.resources
    }), base.defaults, prior, role, plan);
  }
  for (const id of Object.keys(prior?.tools ?? {})) if (!next.tools[id] && role !== "admin") throw new ToolError("Сохранённый инструмент нельзя удалить обходом его прав · " + id, 403);
}
