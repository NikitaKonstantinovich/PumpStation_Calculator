"use client";
import { sharedToolRequest } from "./shared-tool-request";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cadComponentManifest, cadComponentRows, cadContents, cadJobActive, cadReady, cadSnapshotData, digestSnapshot, type CadComponentRow, type CadJob, type CadFormat, type CadManifest } from "./cad-export";
import type { DnEntity, ModelEntity, ProjectConfig, SettingsEntity, SpecEntity } from "./project-config";

async function receive(response: Response, projectId: string): Promise<CadJob | null> {
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Не удалось получить результат SOLIDWORKS.");
  const job = data.job;
  if (job && (job.projectId !== projectId || !/^[a-f0-9-]{36}$/.test(job.id))) throw new Error("Получено задание другого проекта.");
  return job;
}

export const artifactUrl = (job: CadJob, format: CadFormat | "report") =>
  `/api/cad-export/${job.id}/download?format=${format}&snapshotKey=${job.snapshotKey}`;

function useCadJob(identity: ProjectConfig["project"], enabled: boolean, canonical?: string,
  contents?: Pick<CadManifest, "instances" | "warnings">, sourceFingerprint = "", component?: CadComponentRow, statusRefresh = "") {
  const [hash, setHash] = useState<{ canonical: string; key: string | null; error?: string }>();
  const [received, setReceived] = useState<{ targetId: string; job: CadJob | null; loaded: boolean; connectionError: string }>();
  const [error, setError] = useState<{ targetId: string; message: string }>();
  const [pending, setPending] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const downloadRequest = useRef<{ targetId: string; id: string; key: string; format: CadFormat } | null>(null);
  const sequence = useRef(0), lock = useRef<{ targetId: string; controller: AbortController } | null>(null);
  const key = hash && hash.canonical === canonical ? hash.key : null;
  const componentKind = component?.kind;
  const targetId = componentKind ? (key ? `cad-component/${componentKind}/${key}` : null) : identity.id;
  const response = received?.targetId === targetId ? received : undefined;
  const job = response?.job ?? null, loaded = response?.loaded ?? false;
  const connectionError = response?.connectionError ?? "", sending = pending === targetId && targetId !== null;
  const active = enabled && targetId !== null;
  useEffect(() => {
    let current = true;
    if (canonical) digestSnapshot(canonical).then(key => {
      if (current) setHash({ canonical, key });
    }).catch(() => { if (current) setHash({ canonical, key: null, error: "Не удалось проверить идентификатор компоновки." }); });
    return () => { current = false; };
  }, [canonical]);

  useEffect(() => () => {
    if (lock.current?.targetId === targetId) {
      lock.current.controller.abort();
      lock.current = null;
    }
  }, [targetId]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let refreshAfterMutation = refresh > 0;
    const poll = async () => {
      const version = sequence.current;
      let delay = 10000;
      try {
        const requestStatus = componentKind || refreshAfterMutation ? fetch : sharedToolRequest;
        refreshAfterMutation = false;
        const next = await receive(await requestStatus(`/api/cad-export?projectId=${encodeURIComponent(targetId)}`, { cache: "no-store", signal: controller.signal }), targetId);
        if (controller.signal.aborted) return;
        if (version === sequence.current && lock.current?.targetId !== targetId)
          setReceived({ targetId, job: next, loaded: true, connectionError: "" });
        if (cadJobActive(next) || Object.values(next?.artifacts ?? {}).includes("queued") ||
          Object.values(next?.previousAssembly?.artifacts ?? {}).includes("queued")) delay = 1200;
      } catch (e) {
        if (controller.signal.aborted) return;
        if (version === sequence.current && lock.current?.targetId !== targetId)
          setReceived(current => ({ targetId, job: current?.targetId === targetId ? current.job : null,
            loaded: current?.targetId === targetId && current.loaded,
            connectionError: e instanceof Error ? e.message : "Сервис SOLIDWORKS недоступен." }));
      }
      timer = setTimeout(poll, delay);
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, targetId, refresh, componentKind, statusRefresh]);

  const exportJob = job && cadReady(job, key) ? job : job?.previousAssembly;
  const ready = enabled && !connectionError && cadReady(exportJob ?? null, key);
  useEffect(() => {
    const requested = downloadRequest.current;
    if (!requested) return;
    if (requested.targetId !== targetId || requested.key !== key || requested.id !== exportJob?.id || !enabled) { downloadRequest.current = null; return; }
    const state = exportJob.artifacts?.[requested.format];
    if (ready && state === "ready") {
      const link = document.createElement("a");
      link.href = artifactUrl(exportJob, requested.format);
      link.download = "";
      link.click();
      downloadRequest.current = null;
    } else if (state === "failed" || state === "expired" || exportJob.staleReason) downloadRequest.current = null;
  }, [exportJob, key, ready, enabled, targetId]);

  const exporting = Object.values(exportJob?.artifacts ?? {}).includes("queued");
  const busy = sending || cadJobActive(job) || exporting;
  const submit = async (url: string, payload: unknown) => {
    if (!targetId) return null;
    const operation = { targetId, controller: new AbortController() };
    lock.current = operation; sequence.current++; setPending(targetId); setError(undefined);
    try {
      const next = await receive(await fetch(url, { method: "POST", headers: { "Content-Type":"application/json" }, body: JSON.stringify(payload), signal: operation.controller.signal }), targetId);
      if (operation.controller.signal.aborted) return null;
      setReceived(current => ({ targetId, loaded: true, connectionError: "",
        job: current?.targetId === targetId && current.job && next && current.job.previousAssembly?.id === next.id
          ? { ...current.job, previousAssembly: next } : next }));
      return next;
    } catch (e) {
      if (!operation.controller.signal.aborted) setError({ targetId, message: e instanceof Error ? e.message : "Не удалось выполнить запрос." });
      return null;
    } finally {
      if (lock.current === operation) {
        sequence.current++; lock.current = null; setPending(null); setRefresh(n => n + 1);
      }
    }
  };
  const canBuild = active && loaded && !connectionError && !!key && !busy;
  const build = async () => {
    if (!canBuild || lock.current?.targetId === targetId || !contents || !targetId || !key) return;
    const manifest: CadManifest = component ? cadComponentManifest(component, key) : { version: 1, projectId: targetId, projectName: identity.name,
      projectUpdatedAt: identity.updatedAt, sourceFingerprint, coordinates: "right-handed-z-up-mm",
      transformConvention: "solidworks-row-axes-metres", ...contents };
    await submit("/api/cad-export", { requestId: crypto.randomUUID(), snapshotKey: key, manifest });
  };
  const save = async (format: CadFormat) => {
    if (!ready || !exportJob || !key || !targetId || busy || lock.current?.targetId === targetId) return;
    const requested = { targetId, id: exportJob.id, key, format };
    downloadRequest.current = requested;
    const next = await submit(`/api/cad-export/${exportJob.id}/export?format=${format}&snapshotKey=${key}`, {});
    if (!next && downloadRequest.current === requested) downloadRequest.current = null;
  };
  const stale = job && (job.status === "partial" || job.status === "completed") &&
    (job.staleReason || (key && key !== job.snapshotKey) || !canonical);
  return { job, exportJob, ready, busy, canBuild, build, save, statusRevision: refresh,
    error: (error?.targetId === targetId ? error.message : "") || connectionError || (hash?.canonical === canonical ? hash?.error : ""),
    stage: sending ? "Передача запроса…" : exporting ? "Подготовка файла…" : stale ? "Компоновка изменилась. Повторите сборку." : job?.stage,
    stale: !!stale };
}

const CadContext = createContext<(ReturnType<typeof useCadJob> & { components: CadComponentRow[]; identity: ProjectConfig["project"]; componentRefresh: string }) | null>(null);
export function CadProvider({ project, enabled, children }: { project: ProjectConfig; enabled: boolean; children: ReactNode }) {
  const assembly = (project.entities["station-model"] as ModelEntity)?.editor?.assembly;
  const spec = (project.entities["station-spec"] as SpecEntity)?.items;
  const settings = project.entities["station-settings"] as SettingsEntity | undefined;
  const stationType = settings?.stationType;
  const cabinetSeparate = settings?.cabinetSeparate === true;
  const material = (project.entities["station-dn"] as DnEntity)?.collectorMaterial;
  const snapshot = useMemo(() => {
    if (!enabled || !assembly?.components.length) return null;
    try {
      const contents = cadContents(assembly, spec, stationType, material, cabinetSeparate);
      return { contents, canonical: cadSnapshotData(contents.instances), components: cadComponentRows(contents.instances, contents.warnings) };
    } catch (e) { return { error: String(e) }; }
  }, [assembly, enabled, spec, stationType, material, cabinetSeparate]);
  const state = useCadJob(project.project, enabled, snapshot?.canonical, snapshot?.contents, assembly?.sourceFingerprint);
  const componentRefresh = `${project.project.id}/${state.job?.id ?? ""}/${state.job?.status ?? ""}/${state.statusRevision}`;
  return <CadContext.Provider value={{ ...state, identity: project.project, componentRefresh, components: snapshot?.components ?? [],
    error: state.error || snapshot?.error || "" }}>{children}</CadContext.Provider>;
}

export function useCadComponentBuild(row: CadComponentRow) {
  const { identity, componentRefresh } = useCadBuild();
  return useCadJob(identity, true, row.canonical, { instances: row.instances, warnings: row.warnings }, "", row, componentRefresh);
}
export function useCadBuild() {
  const state = useContext(CadContext);
  if (!state) throw new Error("Нет контекста сборки SOLIDWORKS");
  return state;
}
