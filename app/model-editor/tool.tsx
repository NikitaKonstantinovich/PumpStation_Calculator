"use client";
import { useIncrementalCalculation } from "../use-incremental-calculation";
import { prepareAssembly } from "./incremental-assembly";
import { currentPublication } from "../engineering/runtime";
import { sharedToolRequest } from "../shared-tool-request";
import { baseFlangeFaceToPipeEndMm } from "../base-values";
import { refreshSavedDischargeInstruments } from "./instrument-assemblies";
import { editorWithoutSeparateCabinet, removeSeparateCabinet } from "./separate-cabinet";

import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ModelEntity, ProjectConfig, SettingsEntity, SpecEntity } from "../project-config";
import type { Pump } from "../pump-catalog";
import { useRuntimeDiagnostic } from "../diagnostics-ui";
import {
  addManualPipe, assemblyBounds, componentBounds, connectionIssues, createHistory, dimensions,
  distance, worldPoint, editComponent, emptyEditor, execute, mergeAssembly, pumpConnectionsRecovered, recoverInlinePumpModels, recoverPumpConnections, recoverCollectorNipples, recoverEmptyCollectors, recoverLostInsertions, recoverMissingCabinet, recoverThreadedLineGeometry, recoverInlineDischargeValvePose, pipePoints, redo, routeLength, setAutomaticRoute,
  sourceFingerprint, undo, combineProfiles, refreshModelAssets, canSetCrvInlet, setCrvInlet, refreshSavedVerticalFrame, recoverChlftDrawing, type Assembly, type Component, type Edit, type EditorState, type ProfileCatalog, type Vec3,
} from "./model";
import type { ViewportHandle, EditorMode } from "./viewport";
import { SnapDialog } from "./snap-dialog";
import { InsertionDialog, InsertionDetails } from "./insertion-dialog";
import { ChannelFrameDetails,ChannelFramePieces } from "./channel-frame-properties";
import { insertionComponent } from "./insertion-template";
import { ModelLibraryDialog } from "./library-dialog";
import { addLibraryModel, type LibraryModel } from "./library";
import { defaultSnaps } from "./snap-settings";
import { localPoint, snapGeometry, workingPlane, type SnapLine } from "./snap-geometry";
import { moveByPoints, type SnapPick } from "./snap-engine";
import { availableSpecificationPumpKeys, specificationModels, lineGeometryIds, specificationPreparationItems } from "./specification-models";
import { PreparationProgress, useModelPreparation } from "./preparation";
import type { LineCatalog } from "./line-types";
import { CollectorDetails } from "./collector-properties";
import { FastenerDetails } from "./fastener-details";
import { isHardwareRow } from "./flange-fasteners";
import { crvMounting, crvPorts } from "./crv-mounting";
import type { CollectorsEntity } from "../collector-project";
import "./editor.css";
import { CadComponents, CadWarnings } from "../cad-export-menu";

const Viewport = lazy(() => import("./viewport"));
const EMPTY_ASSEMBLY:Assembly = {version:1,sourceFingerprint:"",components:[]};
const EMPTY_PROFILES: ProfileCatalog = { version: 1, profiles: {} };
const EMPTY_LINES: LineCatalog = { version: 1, revision: "pending", items: {}, issues: [] };
const MODEL_SECTIONS = ["Модель", "Предупреждения SOLIDWORKS", "Комплектующие"] as const;
const fmt = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 1 });
const sizeText = (b: ReturnType<typeof assemblyBounds>) => b ? dimensions(b).map(fmt).join(" × ") + " мм" : "—";

function NumberField({ label, value, disabled = false, min, onCommit }: { label: string; value: number; disabled?: boolean; min?: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelBlur = useRef(false);
  const commit = () => {
    if (draft === null) return;
    const parsed = Number(draft.replace(",", "."));
    if (draft.trim() && Number.isFinite(parsed) && Math.abs(parsed) <= 1e6 && (min === undefined || parsed >= min) && Math.abs(parsed - value) > .00001) onCommit(parsed);
    setDraft(null);
  };
  return <label className="model-editor__number"><span>{label}</span><input aria-label={label} type="text" inputMode="decimal" disabled={disabled} value={draft ?? String(Number(value.toFixed(2)))} onChange={e => setDraft(e.target.value)} onBlur={() => { if (cancelBlur.current) { cancelBlur.current = false; return; } commit(); }} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { cancelBlur.current = true; setDraft(null); e.currentTarget.blur(); } }}/></label>;
}

export function ModelTool({ project, catalogue, entity, onChange, cameraScope = "station-model", incremental = false }: {
  project: ProjectConfig; catalogue: Pump[]; entity: ModelEntity; onChange: (next: ModelEntity) => void; cameraScope?: string; incremental?:boolean;
}) {
  const cameraKey = "psc-3d-camera-v1:" + JSON.stringify([project.project.id, cameraScope]);
  const [profiles, setProfiles] = useState<ProfileCatalog | null>(null), [catalogError, setCatalogError] = useState("");
  const [assetError, setAssetError] = useState("");
  const [section, setSection] = useState<typeof MODEL_SECTIONS[number]>("Модель");
  const sectionId = useId();
  const [moreTools, setMoreTools] = useState(false);
  const [treeOpen, setTreeOpen] = useState(true), [propertiesOpen, setPropertiesOpen] = useState(false);
  const [compactPanels, setCompactPanels] = useState(false);
  const [lineResponse, setLineResponse] = useState<{ key: string; data: LineCatalog }>();
  const [lineFailure,setLineFailure]=useState<{key:string;message:string}>();
  const [lineReload, setLineReload] = useState(0);
  const baseValues = (project.entities["station-settings"] as SettingsEntity | undefined)?.baseValues;
  const lineRequest = JSON.stringify({ ids: lineGeometryIds(project), baseVersions: baseValues?.versions });
  const lineRequestKey = JSON.stringify([project.project.id, lineRequest, lineReload]);
  const lineData = lineResponse?.key === lineRequestKey ? lineResponse.data : undefined;
  const lineError=lineFailure?.key===lineRequestKey ? lineFailure.message : "";
  // An edit can select new line fittings. Wait for their actual data (or the
  // normal failure fallback) before building the graph-dependent model.
  const waiting=incremental && (!profiles || !lineData && !lineError);
  const requestedLineRefresh = useRef<{ key: string; fingerprint: string }>(undefined);
  const lineRecoveryKey = useRef<string>(undefined);
  const [mode, setMode] = useState<EditorMode>("translate");
  const [measurement, setMeasurement] = useState<SnapPick[]>([]);
  const [snapOpen, setSnapOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [insertDialog, setInsertDialog] = useState<{ componentId?: string; recordId?: string; angle?: number } | null>(null);
  const [references, setReferences] = useState<SnapPick[]>([]);
  const [parallelLine, setParallelLine] = useState<SnapLine>();
  const [move, setMove] = useState<{ id: string; source?: SnapPick; target?: SnapPick }>();
  const [operationNote, setOperationNote] = useState("");
  const [resetOpen, setResetOpen] = useState(false);
  const resetDialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<ViewportHandle>(null);
  const toolRoot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = toolRoot.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setCompactPanels(element.clientWidth <= 600));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const showTree = treeOpen && !(compactPanels && propertiesOpen);
  // Project loading already validates saved geometry. Rebuilding it here made
  // the next selection event persist a different set of physical fasteners.
  const [initial] = useState(emptyEditor);
  const savedEditor = entity.editor ?? initial;
  const cabinetSeparate = (project.entities["station-settings"] as SettingsEntity | undefined)?.cabinetSeparate === true;
  const spec = project.entities["station-spec"] as SpecEntity | undefined;
  const editor = useMemo(() => editorWithoutSeparateCabinet(savedEditor, cabinetSeparate, spec?.items), [savedEditor, cabinetSeparate, spec]);
  const snaps = editor.objectSnaps ?? defaultSnaps();
  const rules=currentPublication();
  const calculation=useIncrementalCalculation<ReturnType<typeof prepareAssembly> | undefined>([project,catalogue,profiles,lineData,rules,incremental,waiting],
    previous=>waiting ? undefined : prepareAssembly(project,catalogue,profiles??EMPTY_PROFILES,lineData??EMPTY_LINES,incremental ? previous : undefined));
  const generated=calculation?.assembly??EMPTY_ASSEMBLY;
  const recovered = useMemo(() => !waiting && editor.assembly ? recoverCollectorNipples(editor.assembly, generated) : undefined, [editor.assembly, generated,waiting]);
  const assembly = useMemo(() => {
    if (!recovered) return generated;
    const repaired = recoverInlinePumpModels(recoverEmptyCollectors(recovered, generated), generated);
    const withFrame = profiles && lineData && catalogue.length ? refreshSavedVerticalFrame(recoverChlftDrawing(repaired, generated), generated) : repaired;
    return refreshSavedDischargeInstruments(withFrame, generated);
  }, [recovered, generated, profiles, lineData, catalogue.length]);
  const missingPlane = useMemo(() => snaps.plane === "face" && !workingPlane(snaps, snapGeometry(assembly)), [snaps, assembly]);
  const displayAssembly = useMemo(() => {
    const placed = move?.source && move.target ? moveByPoints(assembly, move.id, move.source.point, move.target.point) : assembly;
    return editor.showFasteners === false ? { ...placed, components: placed.components.map(c => c.fastener || c.frameHardware || c.supportFittings ? { ...c, hidden: true } : c) } : placed;
  }, [assembly, move, editor.showFasteners]);
  const [history, setHistory] = useState(() => createHistory(assembly));
  const currentHistory = history.present === assembly ? history : createHistory(assembly);
  const latest = useRef({ project, catalogue, assembly, entity, editor, currentHistory, onChange, lineData, profiles });
  const mounted = useRef(true);
  useEffect(() => { latest.current = { project, catalogue, assembly, entity, editor, currentHistory, onChange, lineData, profiles }; });
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const specification = specificationModels(project), availablePumpKeys = availableSpecificationPumpKeys(generated);
  const pendingPreparation = specificationPreparationItems(specification, catalogue, availablePumpKeys);
  const specificationPrepared = specification.length > 0 && specification.every(item => availablePumpKeys.has(item.key));
  const preparation = useModelPreparation(project.project.id, pendingPreparation, !waiting && !!profiles && !!catalogue.length, async job => {
    if (job.projectId !== latest.current.project.project.id || !mounted.current) return;
    const before = latest.current;
    const planned = refreshModelAssets(before.assembly, before.project, before.catalogue, combineProfiles(before.profiles ?? EMPTY_PROFILES, job.profiles), before.lineData);
    let loadError: unknown;
    try { await viewport.current?.prepareMeshes(planned.components.flatMap(c => c.meshUrl ? [c.meshUrl] : c.shape?.meshUrl ? [c.shape.meshUrl] : [])); }
    catch (error) { loadError = error; }
    if (job.projectId !== latest.current.project.project.id || !mounted.current) return;
    // Read again after loading: users can move/edit components while conversion runs.
    const now = latest.current;
    const effectiveProfiles = combineProfiles(now.profiles ?? EMPTY_PROFILES, job.profiles);
    const refresh = (value: Assembly) => refreshModelAssets(value, now.project, now.catalogue, effectiveProfiles, now.lineData);
    const next = refresh(now.assembly);
    setProfiles(current => combineProfiles(current ?? EMPTY_PROFILES, job.profiles));
    setHistory({ past: now.currentHistory.past.map(refresh), present: next, future: now.currentHistory.future.map(refresh) });
    now.onChange({ ...now.entity, editor: { ...now.editor, assembly: next } });
    if (loadError) throw new Error("Не все STL удалось загрузить. Сохранена компоновка; для недоступных моделей показаны габариты. Проверьте подключение к сервису.");
    setAssetError("");
  });
  const selected = assembly.components.find(c => c.id === editor.selectedId);
  const selectedCrv = selected?.meshUrl && (selected.kind === "pump" || selected.sourceKey === "manual") ? crvMounting(selected.cadSource?.hash) : undefined;
  const selectedFlow = selected?.kind === "pump" ? assembly.crvFlow?.[selected.id] : undefined;
  const selectedInlet = selected?.kind === "pump"
    ? selectedFlow?.sourceHash === selectedCrv?.hash ? selectedFlow?.inlet : undefined
    : selected?.ports.find(port => port.id === "inlet")?.axis?.[0] === -1 ? "port-a"
      : selected?.ports.find(port => port.id === "inlet")?.axis?.[0] === 1 ? "port-b" : undefined;

  const stale = Boolean(editor.assembly && (assembly.sourceFingerprint !== sourceFingerprint(project) || lineData && assembly.lineDataRevision !== lineData.revision));
  const unassigned = assembly.components.filter(c => c.kind === "pump" &&
    c.ports.some(p => p.id === "port-a" || p.id === "port-b"));
  const recoveredPumps = assembly.components.filter(saved => generated.components.some(fresh => pumpConnectionsRecovered(saved, fresh)));
  const issues = useMemo(() => connectionIssues(assembly), [assembly]);
  const sourceWarnings = assembly.components.filter(c => !isHardwareRow(c) && (c.kind === "pump" || c.kind === "equipment")).map(c => c.sourceNote);
  const diagnostic = waiting ? "" : [...(stale ? ["Состав установки изменён. Обновите состав в 3D-редакторе; ручная компоновка сохранена."] : []), ...issues.map(i => i.message), catalogError, assetError, lineError, ...(lineData?.issues ?? [])].filter(Boolean).join("\n");
  useRuntimeDiagnostic("model", "assembly", diagnostic, "warning");
  useEffect(() => {
    const controller = new AbortController();
    const load = lineReload ? fetch : sharedToolRequest;
    void load("/api/model-line-data", { method: "POST", headers: { "Content-Type": "application/json" }, body: lineRequest, signal: controller.signal })
      .then(async response => { const data = await response.json(); if (!response.ok || data.version !== 1) throw new Error(data.error ?? "Некорректные данные обвязки"); return data as LineCatalog; })
      .then(data => { if (!controller.signal.aborted) { setLineResponse({ key: lineRequestKey, data }); setLineFailure(undefined); } })
      .catch(error => { if (!controller.signal.aborted) setLineFailure({key:lineRequestKey,message:`Геометрия обвязки: ${error.message}. Сохранённая сборка остаётся доступной.`}); });
    return () => controller.abort();
  }, [lineRequest, lineRequestKey, lineReload]);
  useEffect(() => {
    if (!profiles || !catalogue.length || !lineData || !spec?.items) return;
    const current = latest.current;
    const request = requestedLineRefresh.current;
    if (request?.key === lineRequestKey) requestedLineRefresh.current = undefined;
    const saved = current.editor.assembly;
    if (!saved) return;
    const explicit = request?.key === lineRequestKey && request.fingerprint === generated.sourceFingerprint;
    const recover = !explicit && lineRecoveryKey.current !== lineRequestKey;
    lineRecoveryKey.current = lineRequestKey;
    const repair = (value: Assembly) => {
      const restored = recoverLostInsertions(recoverChlftDrawing(value, generated), generated, spec.items);
      const connected = recoverPumpConnections(recoverInlinePumpModels(restored, generated), generated);
      const updated = recover ? recoverThreadedLineGeometry(connected, generated) : connected;
      return recoverMissingCabinet(recoverInlineDischargeValvePose(updated, generated), generated, current.project);
    };
    const next = explicit ? mergeAssembly(current.assembly, generated) : repair(saved);
    if (next === saved) return;
    const history = explicit ? execute(current.currentHistory, next) : {
      past: current.currentHistory.past.map(repair), present: next, future: current.currentHistory.future.map(repair),
    };
    const updatedEditor = { ...current.editor, assembly: next };
    const updatedEntity = { ...current.entity, editor: updatedEditor };
    latest.current = { ...current, currentHistory: history, assembly: next, editor: updatedEditor, entity: updatedEntity };
    setHistory(history);
    current.onChange(updatedEntity);
  }, [editor.assembly, profiles, catalogue.length, lineData, lineRequestKey, spec, generated]);
  useEffect(() => {
    const controller = new AbortController();
    void sharedToolRequest("/model-assets/manifest.json"+(project.project.modelLibraryVersion?"?version="+encodeURIComponent(project.project.modelLibraryVersion):""), { signal: controller.signal }).then(r => { if (!r.ok) throw new Error(); return r.json(); }).then((data: ProfileCatalog) => {
      if (data.version !== 1 || !data.profiles || typeof data.profiles !== "object") throw new Error();
      setProfiles(current => combineProfiles(data, current ?? EMPTY_PROFILES));
    }).catch(error => { if (error.name !== "AbortError") { setCatalogError("Библиотека CAD недоступна; используется габаритное представление по каталогу."); setProfiles(EMPTY_PROFILES); } });
    return () => controller.abort();
  }, [project.project.modelLibraryVersion]);
  useEffect(() => {
    const dialog = resetDialog.current;
    if (!dialog) return;
    if (resetOpen && !dialog.open) dialog.showModal();
    if (!resetOpen && dialog.open) dialog.close();
  }, [resetOpen]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !toolRoot.current?.contains(event.target as Node) || (event.target as HTMLElement).closest("input,select,textarea,dialog")) return;
      setMoreTools(false); setMove(undefined); setMode("translate"); setOperationNote(""); setMeasurement([]);
      if (mode === "between1" || mode === "between2") setReferences([]);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [mode]);

  const update = (patch: Partial<EditorState>) => {
    const current = latest.current;
    // Remember the current view in real editor snapshots for project export
    // and older clients. Navigation alone only updates the local viewport.
    const camera = viewport.current?.cameraView();
    const nextEditor = { ...current.editor, ...(camera ? { camera } : {}), ...patch };
    const nextEntity = { ...current.entity, editor: nextEditor };
    latest.current = { ...current, entity: nextEntity, editor: nextEditor, assembly: nextEditor.assembly ?? current.assembly };
    current.onChange(nextEntity);
  };
  const commit = (next: Assembly) => {
    if (move) { setMove(undefined); setMode("translate"); }
    const nextHistory = execute(currentHistory, next); setHistory(nextHistory);
    update({ assembly: nextHistory.present });
  };
  const edit = (id: string, patch: Edit["patch"]) => commit(editComponent(assembly, { id, patch }));
  const reloadLineGeometry = () => {
    const revision = lineReload + 1;
    requestedLineRefresh.current = { key: JSON.stringify([project.project.id, lineRequest, revision]), fingerprint: generated.sourceFingerprint };
    setLineReload(revision);
  };
  const addFromLibrary = async (model: LibraryModel, signal: AbortSignal) => {
    const projectId = project.project.id;
    if (!viewport.current || !model.meshUrl) throw new Error("3D-сцена ещё не готова");
    await viewport.current.prepareMeshes([model.meshUrl]);
    signal.throwIfAborted();
    if (!mounted.current || latest.current.project.project.id !== projectId) throw new Error("Проект изменился во время загрузки модели");
    const current = latest.current, id = `manual-model-${crypto.randomUUID()}`;
    const next = addLibraryModel(current.assembly, model, id);
    setHistory(execute(current.currentHistory, next));
    update({ assembly: next, selectedId: id });
    requestAnimationFrame(() => viewport.current?.fit());
  };
  const cancelOperation = () => { if (mode === "between1" || mode === "between2") setReferences([]); setMove(undefined); setMode("translate"); setOperationNote(""); };
  const activate = (next: EditorMode) => { setMoreTools(false); setMove(undefined); setMode(next); setOperationNote(""); };
  const changeMode = (value: string) => {
    cancelOperation();
    onChange({ ...entity, mode: value === "editor" ? "editor" : "preview", editor: { ...editor, assembly: editor.assembly ?? generated } });
  };
  const changeParameter = (c: Component, key: keyof Component["parameters"], value: number) => edit(c.id, { parameters: { ...c.parameters, [key]: value } });
  const restoreHistory = (next: typeof history) => {
    cancelOperation();
    const present = removeSeparateCabinet(next.present, cabinetSeparate, spec?.items);
    setHistory(present === next.present ? next : { ...next, present });
    update({ assembly: present });
  };
  const numericPose = (c: Component, key: "position" | "rotation", axis: number, value: number) => {
    const next = [...c[key]] as Vec3;
    next[axis] = key === "position" && editor.snap ? Math.round(value / editor.snapStep) * editor.snapStep : value;
    edit(c.id, { [key]: next });
  };
  const pick = (point: SnapPick) => {
    if (mode === "measure") setMeasurement(current => current.length >= 2 || current.length > 0 && current[0].projected !== point.projected ? [point] : [...current, point]);
    if (mode === "move" && move && !move.target) {
      if (!move.source && point.componentId !== move.id) return;
      setMove({ ...move, ...(move.source ? { target: point } : { source: point }) });
    }
    if (mode === "reference1" || mode === "between1") { setReferences([point]); setMode(mode === "between1" ? "between2" : "measure"); setOperationNote("Опорная точка выбрана. Можно измерять или начать перемещение."); }
    if (mode === "between2") { setReferences(current => [...current.slice(0, 1), point]); setMode("measure"); setOperationNote("Две опоры выбраны. Наведите курсор на их середину."); }
    if (mode === "addReference") {
      const c = assembly.components.find(c => c.id === point.componentId);
      if (c) { update({ referencePoints: [...(editor.referencePoints ?? []), { id: crypto.randomUUID(), componentId: c.id, point: localPoint(c, point.point), approximate: point.approximate }] }); setMode("translate"); setOperationNote("Опорная точка сохранена. Её привязка включается в настройках."); }
    }
  };
  if (waiting) return <div className="model-tool" ref={toolRoot} role="status" aria-busy="true">Загрузка данных 3D-модели…</div>;
  const bounds = assemblyBounds(assembly);
  const selectedBounds = selected ? componentBounds(assembly, selected) : null;
  const transformDisabled = !selected || selected.locked || Boolean(selected.routing?.automatic);
  const constructionReference = references[0] ?? (mode === "move" ? move?.source : mode === "measure" && measurement.length === 1 ? measurement[0] : undefined);

  return <div className="model-tool" ref={toolRoot}>
    <div className="model-tool__mode">
      <div className="model-tool__tabs" role="tablist" aria-label="Раздел 3D-модели">
        {MODEL_SECTIONS.map((name, index) => <button key={name} id={`${sectionId}-tab-${index}`} type="button" role="tab"
          aria-selected={section === name} aria-controls={`${sectionId}-panel`} tabIndex={section === name ? 0 : -1} onClick={() => setSection(name)}
          onKeyDown={event => {
            const last = MODEL_SECTIONS.length - 1;
            const next = event.key === "ArrowRight" ? (index + 1) % MODEL_SECTIONS.length
              : event.key === "ArrowLeft" ? (index + last) % MODEL_SECTIONS.length
              : event.key === "Home" ? 0 : event.key === "End" ? last : null;
            if (next === null) return;
            event.preventDefault();
            setSection(MODEL_SECTIONS[next]);
            document.getElementById(`${sectionId}-tab-${next}`)?.focus();
          }}>{name}</button>)}
      </div>
      {section === "Модель" && <><label><select aria-label="Режим 3D модели" value={entity.mode ?? "preview"} disabled={!profiles || !lineData} onChange={event => changeMode(event.target.value)}><option value="preview">Эскиз установки</option><option value="editor">3D редактор</option></select></label><span>{profiles ? "мм · Z вверх" : "Загрузка библиотеки…"}</span></>}
    </div>
    <div className="model-tool__panel" id={`${sectionId}-panel`} role="tabpanel" aria-labelledby={`${sectionId}-tab-${MODEL_SECTIONS.indexOf(section)}`}>
    {section === "Комплектующие" && <CadComponents/>}
    {section === "Предупреждения SOLIDWORKS" && <CadWarnings contains={id => assembly.components.some(c => c.id === id)} onSelect={(id, pieceId) => {
      cancelOperation();
      onChange({ ...entity, mode: "editor", editor: { ...editor, selectedId: id, selectedPieceId: pieceId } });
      setSection("Модель");
    }}/>}
    {section === "Модель" && (entity.mode !== "editor" ? <div className="model-view"><div className="model-view__stage"><span className="model-view__pipe model-view__pipe--one"/><span className="model-view__pipe model-view__pipe--two"/><span className="model-view__pump model-view__pump--one"/><span className="model-view__pump model-view__pump--two"/><span className="model-view__pump model-view__pump--three"/><b>3D</b></div><p className="model-tool__preview-note">Условный эскиз. Для работы с составом проекта выберите «3D редактор».</p></div> : <div className="model-editor" aria-label="3D редактор установки">
      {editor.assembly && recoveredPumps.length > 0 ? <div className="model-editor__migration" role="status">Для {recoveredPumps.map(c=>c.name).join(", ")} доступны координаты всасывающего и напорного патрубков. <button type="button" disabled={!catalogue.length || !profiles || !lineData} onClick={() => commit(mergeAssembly(assembly, generated))}>Обновить патрубки и обвязку</button></div>
        : unassigned.length > 0 && profiles && lineData ? <div className="model-editor__notice" role="status">Для {unassigned.map(c=>c.name).join(", ")} в CAD-профиле не определены всасывающий и напорный патрубки. До проверки направления арматура показана отдельно.</div>
        : editor.assembly && !editor.assembly.lineJoints && <div className="model-editor__migration" role="status">Сохранена старая сборка без обвязки. Обновите состав, чтобы добавить арматуру из спецификации. Ручные положения сохранятся. <button type="button" disabled={!profiles || !lineData} onClick={() => commit(mergeAssembly(assembly, generated))}>Добавить обвязку</button></div>}
      <div className="model-editor__toolbar" role="toolbar" aria-label="Инструменты 3D редактора">
        <button type="button" disabled={!catalogue.length || !profiles || !lineData} onClick={() => commit(mergeAssembly(assembly, generated))}>Обновить состав</button>
        <button type="button" disabled={!catalogue.length || !profiles || !lineData} onClick={() => setResetOpen(true)}>Автокомпоновка</button>
        <span className="model-editor__separator"/>
        <button type="button" onClick={() => restoreHistory(undo(currentHistory))} disabled={!currentHistory.past.length} title="Отменить последнее изменение модели" aria-label="Отменить изменение модели">↶</button><button type="button" onClick={() => restoreHistory(redo(currentHistory))} disabled={!currentHistory.future.length} title="Повторить изменение модели" aria-label="Повторить изменение модели">↷</button>
        <span className="model-editor__separator"/>
        <button type="button" aria-pressed={mode === "translate"} onClick={() => activate("translate")}>Переместить</button><button type="button" aria-pressed={mode === "rotate"} onClick={() => activate("rotate")}>Повернуть</button><button type="button" aria-pressed={mode === "measure"} onClick={() => { activate("measure"); setMeasurement([]); }}>Измерить</button>
        <button type="button" onClick={() => viewport.current?.fit()}>Показать всё</button>
        <button type="button" aria-pressed={showTree} onClick={() => { setTreeOpen(!showTree); if(compactPanels)setPropertiesOpen(false); }}>Сборка</button>
        <button type="button" aria-pressed={propertiesOpen} onClick={() => setPropertiesOpen(value => !value)}>Свойства</button>
        <button type="button" aria-expanded={moreTools} onClick={() => setMoreTools(value => !value)}>Ещё ⋯</button>
      </div>
      {moreTools && <div className="model-editor__extra" role="region" aria-label="Дополнительные инструменты">
        <header><b>Дополнительные инструменты</b><button type="button" aria-label="Закрыть дополнительные инструменты" onClick={() => setMoreTools(false)}>×</button></header>
        <div className="model-editor__extra-actions">
        <button type="button" disabled={transformDisabled || selected?.hidden} aria-pressed={mode === "move"} onClick={() => { if (selected) { setMoreTools(false); setMove({ id: selected.id }); setMode("move"); setOperationNote(""); } }}>Переместить по точкам</button>
        <button type="button" onClick={() => setSnapOpen(true)}>Настройки привязок</button>
        <button type="button" onClick={() => activate("reference1")}>Опора</button><button type="button" disabled={!snaps.types.between} onClick={() => activate("between1")}>Две опоры</button><button type="button" disabled={!snaps.types.parallel} onClick={() => activate("parallelEdge")}>Ребро</button>
        <button type="button" disabled={(editor.referencePoints?.length ?? 0) >= 500} onClick={() => activate("addReference")}>Добавить опорную точку</button>
        <select aria-label="Стандартный вид" defaultValue="" onChange={event => { viewport.current?.standard(event.target.value as "front" | "top" | "right" | "iso"); event.currentTarget.value = ""; }}><option value="" disabled>Вид…</option><option value="iso">Изометрия</option><option value="front">Спереди</option><option value="top">Сверху</option><option value="right">Справа</option></select>
        <label><input type="checkbox" checked={editor.grid} onChange={e => update({ grid: e.target.checked })}/>Сетка</label><label><input type="checkbox" checked={editor.snap} onChange={e => update({ snap: e.target.checked })}/>К сетке</label><label>Шаг <select aria-label="Шаг привязки, мм" value={editor.snapStep} onChange={e => update({ snapStep: Number(e.target.value) })}>{[1, 5, 10, 25, 50, 100, 250, 500, ...(![1, 5, 10, 25, 50, 100, 250, 500].includes(editor.snapStep) ? [editor.snapStep] : [])].sort((a, b) => a - b).map(v => <option key={v} value={v}>{v} мм</option>)}</select></label>
        <label><input type="checkbox" checked={editor.showFasteners !== false} onChange={e => update({ showFasteners: e.target.checked })}/>Показывать крепёж</label>
        <button type="button" onClick={reloadLineGeometry}>Обновить размеры из базы</button>
        <button type="button" disabled={preparation.busy || !profiles || !catalogue.length || !pendingPreparation.length} onClick={() => void preparation.start()}>{preparation.busy && !preparation.connecting ? "Подготовка…" : specificationPrepared ? "3D-модели спецификации готовы" : "Подготовить 3D-модели спецификации"}</button>
        <button type="button" disabled={assembly.components.length >= 500} onClick={() => commit(addManualPipe(assembly, `manual-pipe-${crypto.randomUUID()}`))}>＋ Труба</button>
        <button type="button" onClick={() => setLibraryOpen(true)}>＋ Из библиотеки</button>
        <button type="button" disabled={assembly.components.length >= 500} onClick={() => setInsertDialog({})}>＋ Вставка из базы</button>
        </div>
      </div>}
      <PreparationProgress preparation={preparation} availablePumpKeys={availablePumpKeys} compact/>
      {assembly.components.some(c => c.pumpGeometry?.schematic) && <p className="model-editor__notice" role="status" title="Габариты и/или точки подключения насосов неточны. Размеры и координаты условных насосов нельзя использовать для монтажа.">Условная компоновка · размеры насосов не подтверждены для монтажа.</p>}
      {missingPlane && <p className="model-editor__notice" role="status">Рабочая грань недоступна: компонент скрыт, удалён или геометрия изменилась. Выберите другую грань либо XY/XZ/YZ в настройках. Проекционный выбор приостановлен.</p>}
      {(operationNote || !["translate", "rotate", "measure"].includes(mode)) && <div className="model-editor__operation" role="status">
        <span>{mode === "move" ? !move?.source ? "1. Выберите базовую точку перемещаемого компонента" : !move.target ? "2. Выберите целевую точку. Tab — перебор близких привязок" : `3. Предпросмотр: ${move.source.label} → ${move.target.label}${move.target.projected ? " · Проекция" : ""}` : mode === "planeFace" ? "Выберите прямоугольную грань рамы или круглый торец трубы" : mode === "parallelEdge" ? "Выберите прямое ребро или осевой сегмент для параллельного направления" : mode === "addReference" ? "Выберите точку компонента для сохранения" : ["reference1", "between1"].includes(mode) ? "Выберите опорную точку в сцене" : mode === "between2" ? "Выберите вторую опорную точку" : operationNote}</span>
        {move?.target && <><button type="button" onClick={() => { commit(displayAssembly); cancelOperation(); }}>Подтвердить перемещение</button><button type="button" onClick={() => setMove({ ...move, target: undefined })}>Изменить цель</button></>}
        <button type="button" onClick={cancelOperation}>Отменить действие</button>
      </div>}
      {references.length > 0 && <div className="model-editor__reference-status">Опоры: {references.map(p => p.point.map(fmt).join("; ")).join(" | ")}{parallelLine && " · Ребро для параллельного направления выбрано"}<button type="button" onClick={() => { setReferences([]); setParallelLine(undefined); }}>Сбросить опоры</button></div>}
      {stale && <p className="model-editor__notice" role="status">Состав проекта изменился. Нажмите «Обновить состав»: ручные положения и размеры будут сохранены.</p>}
      <div className={`model-editor__layout ${showTree ? "has-tree" : ""} ${propertiesOpen ? "has-properties" : ""}`}>
        <aside hidden={!showTree} className="model-editor__tree" aria-label="Дерево сборки"><h3>Сборка <small>{assembly.components.filter(c=>!isHardwareRow(c)).length}</small><button type="button" aria-label="Скрыть дерево сборки" onClick={()=>setTreeOpen(false)}>×</button></h3>
          {!assembly.components.length && <p>Выберите насос в подборе, затем нажмите «Обновить состав».</p>}
          {assembly.components.filter(c => !c.line && !c.fastener && !c.frameHardware && !c.supportFittings && c.kind !== "pump").map(treeRow)}
          <details open className="model-editor__tree-group"><summary>Крепёж рамы, опор и ШУ ({assembly.components.filter(c=>c.frameHardware||c.supportFittings).length})</summary>{assembly.components.filter(c=>c.frameHardware||c.supportFittings).map(treeRow)}</details>
          <details open className="model-editor__tree-group"><summary>Крепёж соединений ({assembly.components.filter(c=>c.fastener).length})</summary>{assembly.components.filter(c=>c.fastener).map(treeRow)}</details>
          {[1, 2].map(circuit => <details key={circuit} open className="model-editor__tree-group"><summary>Контур {circuit}</summary>{assembly.components.filter(c => c.kind === "pump" && c.id.startsWith(`pump-${circuit}-`)).map(pump => <details open key={pump.id}><summary>{pump.name}</summary>{treeRow(pump)}{(["suction", "discharge"] as const).map(side => <details open key={side}><summary>{side === "suction" ? "Всасывающая линия" : "Напорная линия"}</summary>{assembly.components.filter(c => c.line?.pumpId === pump.id && c.line.side === side).map(treeRow)}</details>)}</details>)}</details>)}
          <p className="model-editor__tree-key">Флажки: видимость / фиксация</p>
        </aside>
        <div className="model-editor__stage">
          <Suspense fallback={<div className="model-editor__loading">Загрузка 3D-сцены…</div>}>
            <Viewport key={cameraKey} ref={viewport} assembly={displayAssembly} selectedId={editor.selectedId} selectedPieceId={editor.selectedPieceId}
              grid={editor.grid} showFasteners={editor.showFasteners} snapStep={editor.snap ? editor.snapStep : null} mode={mode} camera={editor.camera} cameraStorageKey={cameraKey}
              measurement={measurement.map(p => p.point)} snaps={snaps} referencePoints={editor.referencePoints ?? []}
              reference={constructionReference?.point} referenceApproximate={constructionReference?.approximate}
              secondReference={references[1]?.point} secondReferenceApproximate={references[1]?.approximate}
              parallelLine={parallelLine} movingId={move?.id} moveHasSource={!!move?.source} preview={!!move?.target}
              onPick={pick} onCancel={() => { cancelOperation(); setMeasurement([]); }}
              onLine={line => { setParallelLine(line); setMode("reference1"); setOperationNote(""); }}
              onPlane={face => { setMeasurement([]); update({ objectSnaps: { ...snaps, plane: "face", face: { componentId: face.componentId, featureId: face.id } } }); setMode("measure"); setOperationNote("Рабочая плоскость выбрана. Для проекции включите соответствующий флажок."); }}
              onSelect={(selectedId, selectedPieceId) => { cancelOperation(); if(selectedId)setPropertiesOpen(true); update({ selectedId, selectedPieceId }); }}
              onTransform={(id, position, rotation) => edit(id, { position, rotation })}
              onAssetError={message => setAssetError(message)}/>
          </Suspense>
          <div className="model-editor__axes" aria-hidden="true"><span>X</span><span>Y</span><span>Z ↑</span></div>
          <p className="model-editor__hint">{mode === "measure" || mode === "move" ? "Точка: щелчок · Tab: следующая привязка · Escape: отмена · перетаскивание: камера" : "ЛКМ — вращение · ПКМ — панорама · колесо — масштаб"}</p>
          {measurement.length > 0 && <div className="model-editor__measurement" role="status">{measurement.length === 2 ? `${measurement.some(p => p.approximate) ? "≈ " : ""}${fmt(distance(measurement[0].point, measurement[1].point))} мм · ${measurement[0].projected ? "Проекция" : "3D"}` : "Выберите вторую точку"}<button type="button" onClick={() => setMeasurement([])} aria-label="Сбросить измерение">×</button></div>}
        </div>
        <aside hidden={!propertiesOpen} className="model-editor__properties" aria-label="Свойства компонента">
          <h3>Свойства<button type="button" aria-label="Скрыть свойства компонента" onClick={()=>setPropertiesOpen(false)}>×</button></h3>{selected ? <div key={selected.id}>
            <b>{selected.name}</b><p className="model-editor__source">{selected.collector ? "Размеры из расчёта коллектора и выбранных позиций каталога. Монтажные допущения указаны ниже." : selected.sourceNote}</p>
            {selected.channelFrame && <ChannelFrameDetails component={selected} selectedPieceId={editor.selectedPieceId} onSelect={selectedPieceId=>update({selectedPieceId})} onReplace={next=>commit({...assembly,components:assembly.components.map(c=>c.id===next.id?next:c)})}/>}
            {selectedCrv && <fieldset className="model-editor__crv-flow">
              <legend>Направление потока CRV</legend>
              <p>Сверьте стрелку на корпусе насоса и выберите патрубок со стороны, откуда она направлена.</p>
              {crvPorts(selectedCrv).map((port, i) => {
                const side = i === 0 ? "port-a" : "port-b", label = i === 0 ? "A (−X)" : "B (+X)";
                const confirmed = selectedInlet === side;
                return <div key={side}>
                  <button type="button" aria-pressed={confirmed} disabled={!profiles || !lineData || !canSetCrvInlet(selected) || confirmed}
                    onClick={() => profiles && lineData && commit(setCrvInlet(assembly, selected, side, project, catalogue, profiles, lineData))}>
                    {confirmed ? `Вход ${label} подтверждён` : `Подтвердить вход ${label}`}
                  </button>
                  <p><span aria-hidden="true" style={{ color: i === 0 ? "#2578c4" : "#b8610d" }}>●</span> X/Y/Z в сборке {worldPoint(selected, port.point).map(fmt).join(" / ")} мм</p>
                </div>;
              })}
              {!canSetCrvInlet(selected) && <p>Для перестроения обвязки снимите фиксацию и верните насос в автоматическое положение.</p>}
            </fieldset>}
            {selected.collector && <CollectorDetails component={selected} card={(project.entities["station-collectors"] as CollectorsEntity)[selected.collector.template.side]} data={lineData} baseFlangeOffsetMm={baseFlangeFaceToPipeEndMm(baseValues?.values)} selectedPieceId={editor.selectedPieceId} onSelect={selectedPieceId => update({selectedPieceId})} onReplace={next => commit({...assembly,components:assembly.components.map(c=>c.id===next.id?next:c)})}/>}
            {selected.line && <><p>Спецификация: {selected.line.specPosition} · {selected.line.quantity} шт.</p><p>Геометрия: {{ cad: "CAD", parametric: "По подтверждённым размерам", outline: "Предварительный контур", missing: "Нет геометрии" }[selected.line.fidelity]}</p><p>Монтажная длина: {selected.line.length === null ? "Не задана" : `${fmt(selected.line.length)} мм`}</p>{selected.shape?.innerMm && selected.shape.outerMm && <p>Наружный Ø{fmt(selected.shape.outerMm)} · внутренний Ø{fmt(selected.shape.innerMm)} · стенка {fmt((selected.shape.outerMm - selected.shape.innerMm) / 2)} мм</p>}</>}
            {selected.insertion && <><InsertionDetails template={selected.insertion.template}/><details><summary>Видимость деталей</summary>{selected.insertion.template.geometry.pieces.map(p => <label key={p.id} className="model-editor__toggle"><input type="checkbox" checked={!selected.insertion!.hiddenPieceIds.includes(p.id)} onChange={e => commit({ ...assembly, components: assembly.components.map(c => c.id === selected.id && c.insertion ? { ...c, insertion: { ...c.insertion, hiddenPieceIds: e.target.checked ? c.insertion.hiddenPieceIds.filter(id => id !== p.id) : [...c.insertion.hiddenPieceIds, p.id] } } : c) })}/>{p.name}</label>)}</details>{selected.insertion.template.source.recordId && <button type="button" disabled={selected.locked} onClick={() => setInsertDialog({ componentId: selected.id, recordId: selected.insertion!.template.source.recordId!, angle: selected.insertion!.template.geometry.eccentricAngleDeg })}>Обновить из базы / эксцентриситет</button>}</>}
            {selected.cadSource && <details><summary>Источник модели</summary><p className="model-editor__source">{selected.cadSource.path.split("/").pop()}</p></details>}
            {selected.fastener && <FastenerDetails component={selected} assembly={assembly} onSelect={id=>update({selectedId:id,selectedPieceId:undefined})}/>}
            <label className="model-editor__toggle"><input type="checkbox" checked={selected.locked} disabled={!!selected.fastener} onChange={e => edit(selected.id, { locked: e.target.checked })}/>Зафиксировать компонент</label>
            <label className="model-editor__toggle"><input type="checkbox" checked={!selected.hidden} onChange={e => edit(selected.id, { hidden: !e.target.checked })}/>Показывать компонент</label>
            <label className="model-editor__opacity">Непрозрачность <input aria-label="Непрозрачность компонента" type="range" min="0.1" max="1" step="0.1" value={selected.opacity} onChange={e => edit(selected.id, { opacity: Number(e.target.value) })}/></label>
            {selected.routing && <label className="model-editor__toggle"><input type="checkbox" checked={selected.routing.automatic} disabled={selected.locked} onChange={e => commit(setAutomaticRoute(assembly, selected.id, e.target.checked))}/>Следовать патрубкам</label>}
            {selected.routing?.automatic && <p className="model-editor__source">Трасса перестраивается по патрубкам. Для перемещения отключите «Следовать патрубкам».</p>}
            <h4>Положение, мм</h4>{(["X", "Y", "Z"] as const).map((label, i) => <NumberField key={label} label={`${label}, мм`} value={selected.position[i]} disabled={transformDisabled} onCommit={value => numericPose(selected, "position", i, value)}/>)}
            <h4>Поворот, °</h4>{(["X", "Y", "Z"] as const).map((label, i) => <NumberField key={label} label={`Поворот ${label}, °`} value={selected.rotation[i]} disabled={transformDisabled} onCommit={value => numericPose(selected, "rotation", i, value)}/>)}
            {selected.kind === "frame" && !selected.channelFrame && <><h4>Размеры рамы, мм</h4>{(["length", "width", "height"] as const).map((key, i) => <NumberField key={key} label={["Длина, мм", "Ширина, мм", "Высота, мм"][i]} value={selected.parameters[key]} min={1} disabled={selected.locked} onCommit={v => changeParameter(selected, key, v)}/>)}</>}
            {(selected.kind === "collector" || selected.kind === "pipe") && <><h4>Геометрия, мм</h4>{(!selected.routing) && <NumberField label="Длина, мм" value={selected.parameters.length} disabled={selected.locked} min={1} onCommit={v => changeParameter(selected, "length", v)}/>}<NumberField label="Наружный диаметр, мм" value={selected.parameters.diameter} disabled={selected.locked} min={1} onCommit={v => changeParameter(selected, "diameter", v)}/>{selected.routing?.automatic && <NumberField label="Отступ трассы, мм" value={selected.parameters.routeOffset} disabled={selected.locked} onCommit={v => changeParameter(selected, "routeOffset", v)}/>}</>}
            {selected.kind === "pipe" && <p>Длина по оси: {fmt(routeLength(assembly, selected))} мм</p>}
            {selected.kind === "pipe" && <><NumberField label="Толщина стенки, мм" value={selected.parameters.wallThickness ?? 0} disabled={selected.locked} min={.1} onCommit={v => changeParameter(selected, "wallThickness", v)}/>{!selected.parameters.wallThickness && <p>Толщина стенки не задана: показан предварительный контур.</p>}</>}
            <h4>Габариты в осях установки</h4><p data-testid="component-dimensions">{selected.pumpGeometry?.envelope === "incomplete" ? "Не подтверждены полностью" : selected.collector && !selected.collector.template.main ? "Не подтверждены" : sizeText(selectedBounds)}</p>
            {selected.pumpGeometry && <p>Габариты насоса L × W × H: {selected.pumpGeometry.dimensionsMm.map(v => v === null ? "—" : fmt(v)).join(" × ")} мм{selected.pumpGeometry.envelope === "incomplete" ? " · неизвестные размеры обозначены прочерком" : ""}</p>}
            {selected.ports.length > 0 && <details><summary>Точки подключения ({selected.ports.length})</summary>{selected.ports.map(p => {
              const fit = assembly.lineJoints?.find(j => j.axialThreadFit && [j.a, j.b].some(end => end.componentId === selected.id && end.portId === p.id));
              return <p key={p.id}>{p.id} · локальные X/Y/Z {p.point.map(fmt).join(" / ")} мм · в установке {worldPoint(selected, p.point).map(fmt).join(" / ")} мм
                {p.thread && ` · ${p.thread}${p.gender === "male" ? " НР" : p.gender === "female" ? " ВР" : ""}`}
                {p.threadDepthMm !== undefined && ` · предел захода ${fmt(p.threadDepthMm)} мм`}
                {fit && ` · посадка в 3D ${fmt(fit.overlap)} мм`}
                {p.provisional ? " · предварительно" : ""}</p>;
            })}</details>}
            {selected.routing && <details><summary>Точки трассы</summary>{pipePoints(assembly, selected).map((p, i) => <p key={i}>{p.map(fmt).join("; ")} мм</p>)}</details>}
          </div> : <p>Выберите компонент в сцене или дереве сборки.</p>}
        </aside>
      </div>
      <div className="model-editor__status"><span>Габариты установки: <b data-testid="assembly-dimensions">{assembly.components.some(c => c.pumpGeometry?.envelope === "incomplete" || c.pumpGeometry?.schematic) ? "Приблизительно: " : ""}{sizeText(bounds)}</b></span><span>Упрощённая монтажная модель · {issues.length ? `замечаний: ${issues.length}` : "разрывов соединений не обнаружено"}</span></div>
      <details className="model-editor__diagnostics"><summary>Данные и замечания</summary><p>Обвязка строится по позициям спецификации. Неподтверждённые размеры, посадки и стыки отмечены; символы отсутствующих деталей не являются физической геометрией. Обновление состава сохраняет ручную компоновку. Явная «Автокомпоновка» перестраивает расположение. Ручные размеры редактора не меняют спецификацию.</p>{[...new Set(sourceWarnings)].map(note => <p key={note}>{note}</p>)}{diagnostic && <p role="status">{diagnostic}</p>}</details>
      <dialog ref={resetDialog} className="model-editor__reset" aria-label="Повторная автокомпоновка" onCancel={() => setResetOpen(false)}><b>Построить новую компоновку?</b><p>Будут заменены ручные положения, размеры, фиксации и добавленные трубы. Текущее состояние можно вернуть кнопкой «Отмена» в редакторе.</p><button type="button" onClick={() => { commit(generated); updateSelectionAfterReset(); }}>Построить заново</button><button type="button" onClick={() => setResetOpen(false)}>Сохранить ручные правки</button></dialog>
      <SnapDialog open={snapOpen} settings={snaps} grid={editor.snap} gridStep={editor.snapStep} onChange={objectSnaps => {
        if (objectSnaps.plane !== snaps.plane || objectSnaps.types.project !== snaps.types.project) setMeasurement([]);
        update({ objectSnaps });
      }} onGrid={(snap, snapStep) => update({ snap, snapStep })} onClose={() => setSnapOpen(false)} onPlaneFace={() => { setSnapOpen(false); activate("planeFace"); }} references={editor.referencePoints?.length ?? 0} onClearReferences={() => update({ referencePoints: [] })}/>
      {insertDialog && <InsertionDialog recordId={insertDialog.recordId} initialAngle={insertDialog.angle} full={!insertDialog.componentId && assembly.components.length >= 500} onClose={() => setInsertDialog(null)} onAdd={template => {
        const old = assembly.components.find(c => c.id === insertDialog.componentId), fresh = insertionComponent(template, old?.id ?? `manual-insert-${crypto.randomUUID()}`);
        if (!old) { const envelope = assemblyBounds(assembly); if (envelope) fresh.position = [envelope[3] + 100, 0, 0]; }
        if (old) {
          Object.assign(fresh, { position: old.position, rotation: old.rotation, hidden: old.hidden, locked: old.locked, opacity: old.opacity });
          fresh.insertion!.hiddenPieceIds = old.insertion?.hiddenPieceIds.filter(id => template.geometry.pieces.some(p => p.id === id)) ?? [];
          if (old.line) {
            fresh.equipmentId = old.equipmentId; fresh.sourceKey = old.sourceKey;
            fresh.line = { ...old.line, manualGeometry: true, length: template.geometry.totalLengthMm, issues: [...template.issues, ...template.warnings, "Шаблон вставки изменён вручную; обновление состава сохраняет эту геометрию"], fidelity: template.status === "incomplete" ? "outline" : "parametric" };
          }
        }
        commit({ ...assembly, components: old ? assembly.components.map(c => c.id === old.id ? fresh : c) : [...assembly.components, fresh] });
      }}/>}
      {libraryOpen && <ModelLibraryDialog version={project.project.modelLibraryVersion} onClose={() => setLibraryOpen(false)} onAdd={addFromLibrary} full={assembly.components.length >= 500}/>}
    </div>)}
    </div>
  </div>;

  function updateSelectionAfterReset() { setResetOpen(false); setMeasurement([]); }
  function treeRow(c: Component) { if (isHardwareRow(c)) return null; const row=<div key={c.id} className={`model-editor__tree-row ${selected?.id === c.id ? "is-selected" : ""}`}>
    <button type="button" className="model-editor__tree-name" aria-pressed={selected?.id === c.id} title={c.name + "\n" + c.sourceNote} onClick={() => { setPropertiesOpen(true); update({ selectedId: c.id, selectedPieceId: undefined }); }}>{c.name}{c.line && c.line.quantity !== 1 ? ` ×${c.line.quantity}` : ""}{c.orphaned || c.line?.fidelity === "missing" || c.fastener?.status === "blocked" ? " ⚠" : ""}</button>
    <input aria-label={`Показывать ${c.name}`} type="checkbox" checked={!c.hidden} onChange={e => edit(c.id, { hidden: !e.target.checked })}/>
    <input aria-label={`Зафиксировать ${c.name}`} title="Зафиксировать" type="checkbox" checked={c.locked} disabled={!!c.fastener} onChange={e => edit(c.id, { locked: e.target.checked })}/>
  </div>;
    return c.channelFrame?<div key={c.id}>{row}<details className="model-editor__tree-group"><summary>Детали рамы ({c.channelFrame.members.length})</summary>
      <ChannelFramePieces component={c} selectedPieceId={selected?.id===c.id?editor.selectedPieceId:undefined} onSelect={selectedPieceId=>{setPropertiesOpen(true);update({selectedId:c.id,selectedPieceId});}} onReplace={next=>commit({...assembly,components:assembly.components.map(old=>old.id===next.id?next:old)})}/>
    </details></div>:row;
  }
}
