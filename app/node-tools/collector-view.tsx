"use client";
import { lookupCollector } from "../collector-api";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { CollectorConstructor } from "../collector-constructor";
import { configurationFingerprint, type CollectorCatalog, type CollectorType } from "../collector-calculations";
import type { CollectorCardState, CollectorsEntity } from "../collector-project";
import type { SettingsEntity } from "../project-config";
import { pressureChecksEnabled } from "../pressure-check-policy";
import type { ParameterWrite, View } from "./schema";
import type { CollectorViewData } from "./collector-nodes";

type Props = { view: View; disabled: boolean; change: (key: string, value: unknown) => void; writes?: (values: ParameterWrite[]) => void };
type LookupResult = (type: CollectorType, projectId: string, code: string, fingerprint: string, patch: Partial<CollectorCardState>) => void;

function useCollectorLookup(type: CollectorType, data: CollectorViewData | undefined, enabled: boolean, apply: LookupResult) {
  const state = data?.result.entity[type];
  const projectId = data?.result.project?.project.id;
  const code = state?.code;
  const fingerprint = state?.configuration && configurationFingerprint(state.configuration);
  // An error on entry gets one check. Reporting that error again does not start another request.
  const pending = state?.databaseStatus === "unchecked" || state?.databaseStatus === "error";
  const start = useEffectEvent((signal: AbortSignal) => {
    if (!state?.configuration || !projectId || !code || !fingerprint) return;
    const finish = (patch: Partial<CollectorCardState>) => {
      if (!signal.aborted) apply(type, projectId, code, fingerprint, patch);
    };
    lookupCollector(code, state.configuration, signal).then(
      ({ collector }) => finish({ database: collector, databaseStatus: collector ? "found" : "missing", databaseError: undefined }),
      error => finish({ database: null, databaseStatus: "error", databaseError: error instanceof Error ? error.message : String(error) }),
    );
  });
  useEffect(() => {
    if (!enabled || !pending || !projectId || !code || !fingerprint) return;
    const controller = new AbortController();
    start(controller.signal);
    return () => controller.abort();
  }, [enabled, pending, projectId, code, fingerprint]);
}

export function CollectorNodeView({ view, disabled, change, writes }: Props) {
  const data = (view as View & { collector?: CollectorViewData }).collector;
  const [catalogNotice, setCatalogNotice] = useState("");
  const binding = data?.stateBinding;
  const blocked = disabled || !binding || !binding.active || !binding.editable || binding.mode !== "user";
  const latest = useRef({ data, blocked, change, writes });
  useLayoutEffect(() => { latest.current = { data, blocked, change, writes }; }, [data, blocked, change, writes]);
  function update(type: CollectorType, patch: Partial<CollectorCardState>, expected?: string) {
    const current = latest.current, d = current.data, b = d?.stateBinding;
    if (current.blocked || !d || !b) return;
    const state = d.result.entity[type];
    if (expected && (!state.configuration || configurationFingerprint(state.configuration) !== expected)) return;
    const value: CollectorsEntity = { ...d.result.entity, [type]: { ...state, ...patch } };
    latest.current = { ...current, data: { ...d, result: { ...d.result, entity: value } } };
    if (current.writes) current.writes([{ binding: b, value }]); else current.change(b.key, value);
  }
  const applyLookup: LookupResult = (type, projectId, code, fingerprint, patch) => {
    const current = latest.current.data;
    if (current?.result.project?.project.id !== projectId || !current.commands.actions.includes("lookup")) return;
    const state = current.result.entity[type];
    if (state.code !== code || (state.databaseStatus !== "unchecked" && state.databaseStatus !== "error")) return;
    update(type, patch, fingerprint);
  };
  const lookupEnabled = !blocked && !!data?.commands.actions.includes("lookup");
  useCollectorLookup("suction", data, lookupEnabled, applyLookup);
  useCollectorLookup("discharge", data, lookupEnabled, applyLookup);
  if (!data?.result.project) return <p role="status">{data?.result.issues.map(issue => issue.message).join(" · ") || "Подключите результат расчёта DN"}</p>;
  const settings = data.result.project.entities["station-settings"] as SettingsEntity;
  const acceptCatalog = (catalog: CollectorCatalog) => {
    if (catalog.version !== data.result.catalog?.version) setCatalogNotice("Справочник коллекторов изменился. Обновите справочники инструмента, затем проверьте расчёт: используется закреплённая версия.");
  };
  const confirmCalculation = (type: CollectorType, state: CollectorCardState, fingerprint: string) => {
    const calculation = latest.current.data?.calculations[type];
    if (!calculation || calculation.fingerprint !== fingerprint || calculation.catalogVersion !== latest.current.data?.result.catalog?.version) throw Error("Подключите актуальную ноду расчёта состава и стоимости коллекторов.");
    update(type, { calculation, calculationConfirmedAt: new Date().toISOString(), calculationSourceFingerprint: state.sourceFingerprint, currentCatalogVersion: calculation.catalogVersion, status: calculation.complete ? "complete" : "incomplete" }, fingerprint);
  };
  return <section className="nt-collector-constructor" aria-label="Конструктор коллекторов">
    {catalogNotice && <p role="status" className="collector-warning">{catalogNotice}</p>}
    {!data.commands.actions.length && <p className="collector-note">Действия с базой не подключены в нодовом редакторе.</p>}
    <fieldset disabled={blocked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }} aria-label="Настройки и действия конструктора коллекторов">
      <CollectorConstructor canCustomize={data.canCustomize} automaticLookupEnabled={lookupEnabled} pressureChecksEnabled={pressureChecksEnabled(settings)}
        entity={data.result.entity} inletHead={settings.inletHead} catalog={data.result.catalog}
        catalogError={data.result.catalog ? "" : "Справочник комплектующих коллекторов не загружен"}
        previewByType={data.calculations} allowedActions={data.commands.actions} onCalculate={confirmCalculation} onCatalog={acceptCatalog} onChange={update}/>
    </fieldset>
  </section>;
}
