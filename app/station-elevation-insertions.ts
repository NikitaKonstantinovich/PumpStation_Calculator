import { pumpCount } from "./collector-calculations";
import { baseFlangeFaceToPipeEndMm } from "./base-values";
import type { CollectorsEntity } from "./collector-project";
import type { ComponentsDatabase } from "./component-database-types";
import { elevationInsertionBom, elevationInsertionFittings, reallocateElevationCollectorTerminals } from "./elevation-insertion-bom";
import { elevationRoute, minimumElevationRun } from "./elevation-route";
import { offsetPumpSides } from "./frame-calculation/pump-port-elevations";
import { itemDn } from "./line-spec-parts";
import { elevationBranchEndpoints, type ElevationBranchEndpoint } from "./model-editor/elevation-probe";
import { threadedOverlap, type ThreadFitPort } from "./model-editor/line-types";
import type { ProjectConfig, SettingsEntity, SpecEntity, SpecItem } from "./project-config";
import type { Pump } from "./pump-catalog";
import { stationLineGeometry } from "./station-line-geometry";
import { saddleStartMm } from "./collector-threaded-outlets";

const display = (value: number) => value.toLocaleString("ru-RU",{maximumFractionDigits:1});

/** The collector catalogue owns the unmodified part. Only this station's installed collector loses stock. */
function baseRows(rows: SpecItem[]) {
  return rows.filter(row => !row.elevationInsertion).map(row => {
    if (!row.elevationCollectorAdjustment) return row;
    const { elevationCollectorAdjustment, ...original } = row;
    return {...original, price: elevationCollectorAdjustment.originalPrice};
  });
}

export function stationElevationInsertions(project: ProjectConfig, pumps: Pump[] | null, database?: ComponentsDatabase): ProjectConfig {
  const spec = project.entities["station-spec"] as SpecEntity;
  const dirty = spec.items.some(row => row.elevationInsertion || row.elevationCollectorAdjustment);
  const rows = dirty ? baseRows(spec.items) : [...spec.items];
  const withRows = (): ProjectConfig => ({...project, entities:{...project.entities, "station-spec":{...spec, items:rows}}});
  if (!pumps || !database) return dirty ? withRows() : project;
  const differences = offsetPumpSides(project, pumps, database);
  if (!Object.keys(differences).length) return dirty ? withRows() : project;
  const collectors = project.entities["station-collectors"] as CollectorsEntity;
  const settings = project.entities["station-settings"] as SettingsEntity | undefined;
  const pipeFlangeOffsetMm = baseFlangeFaceToPipeEndMm(settings?.baseValues?.values);
  const components = database;
  const baseline = dirty ? withRows() : project;
  const measured = elevationBranchEndpoints(baseline,pumps,stationLineGeometry(baseline,components));
  for (const side of ["suction","discharge"] as const) {
    const card = collectors[side], config = card.configuration, contour = config?.secondary;
    if (!config || !contour?.dn || !pumpCount(contour)) continue;
    const valve = rows.find(row => row.option === (side === "suction" ? "secondarySuctionValve" : "secondaryDischargeValve"));
    const valvePart = valve?.equipmentId && database.items.find(i => i.id === valve.equipmentId);
    const fittings = elevationInsertionFittings(database,{circuit:2, side, material:config.material, pn:contour.pn, connection:contour.connection,
      branchDn:contour.dn, valveDn:(valvePart && itemDn(valvePart)) || contour.dn, collectorCalculation:card.calculation},pipeFlangeOffsetMm);
    const reducer = fittings.endPieces.find(p => p.eccentric);
    const reducerRise = reducer?.outerDiameterMm && reducer.outletDiameterMm ? (reducer.outerDiameterMm - reducer.outletDiameterMm)/2 : 0;
    const thread = fittings.endPieces.find(p => p.role === "threadEnd");
    const terminal: ThreadFitPort | undefined = thread && { axis: [1, 0, 0], connection: "threaded", plane: "thread-reference",
      dn: fittings.valveDn, gender: "male", thread: thread.thread, threadDepthMm: thread.threadLengthMm ?? undefined };
    const flangeSeatMm = fittings.minimumHorizontalPipeMm ?? 0;
    const branchEnds = new Map(measured.filter(e => e.circuit === 2 && e.side === side).map(e => [e.pumpId,e]));
    const needsInsert = (e: ElevationBranchEndpoint) => Math.abs(e.deltaZMm) > 0.1 || e.alignedFace === false;
    const bendRise = (dz: number) => Math.abs(dz - reducerRise) <= 0.1 ? 0 : dz - reducerRise;
    const finishLength = (endpoint?: ElevationBranchEndpoint) => Math.max(0,(fittings.endLengthMm ?? 0) - threadedOverlap(endpoint?.threadPort, terminal));
    let outwardMm = 0;
    for (const endpoint of branchEnds.values()) {
      if (!needsInsert(endpoint) || (bendRise(endpoint.deltaZMm) !== 0 && !fittings.bendRadiusMm) || fittings.endLengthMm == null) continue;
      const shape = elevationRoute(endpoint.horizontalMm,bendRise(endpoint.deltaZMm),fittings.bendRadiusMm ?? 0,finishLength(endpoint));
      const deficit = minimumElevationRun(shape) + flangeSeatMm - endpoint.horizontalMm;
      if (deficit > 0.01 && deficit >= endpoint.availableStubTrimMm - 0.01) outwardMm = Math.max(outwardMm,deficit);
    }
    const originalEnd = card.calculation?.bom.find(row => row.role === "branch2-pipe" && row.kind === "threadEnd");
    const blank = originalEnd && database.collectorCatalog.components.find(part => part.id === originalEnd.componentId);
    const insertAt = (e: ElevationBranchEndpoint) => needsInsert(e) || !!blank && outwardMm > 0;
    const direct = measured.filter(e => e.side === side && (e.circuit === 1 || !insertAt(e)));
    let installed = 0, totalTrim = 0, cutMm = 0;
    const groups = new Map<string, SpecItem>();
    function add(pumpId: string, endpoint: ElevationBranchEndpoint | undefined, dz: number) {
      const length = fittings.endLengthMm, radius = fittings.bendRadiusMm;
      const run = (endpoint?.horizontalMm ?? 0) + outwardMm;
      const finish = finishLength(endpoint);
      let route = elevationRoute(run, bendRise(dz), radius ?? 0, finish);
      let stubTrimMm = 0;
      if (!endpoint || length === null || (!radius && bendRise(dz) !== 0)) {
        route.issue = !endpoint ? "Не определены монтажные плоскости патрубка коллектора и арматуры этой ветви." : "Не определены размеры отводов или присоединительных деталей.";
      } else {
        const shortage = Math.max(0,minimumElevationRun(route) + flangeSeatMm - run);
        if (shortage > 0.01 && shortage < endpoint.availableStubTrimMm - 0.01) {
          stubTrimMm = shortage;
          route = elevationRoute(run + shortage, bendRise(dz), radius ?? 0, finish);
        }
      }
      if (blank && (!endpoint?.saddle || !fittings.pipe.componentId || !fittings.outerDiameterMm || !fittings.innerDiameterMm))
        route.issue ??= "Не определены размеры трубы для сварного патрубка коллектора.";
      const key = [route.horizontalMm,route.deltaZMm,stubTrimMm,finish].map(v=>v.toFixed(4)).join("/") + (route.issue ?? "");
      if (!route.issue) {
        installed++;
        totalTrim += stubTrimMm;
        if (blank && endpoint?.saddle && fittings.outerDiameterMm) {
          const {endMm, headerOuterMm, offsetMm} = endpoint.saddle;
          cutMm += endMm - stubTrimMm - saddleStartMm(headerOuterMm, fittings.outerDiameterMm, offsetMm);
        }
      }
      const same = groups.get(key);
      if (same?.elevationInsertion) { same.quantity++; same.elevationInsertion.pumpIds.push(pumpId); return; }
      const {parts,price,issues} = elevationInsertionBom(fittings,route,components);
      const endNote = thread && finish === length ? "Длина сгона учтена целиком. Глубину свинчивания уточнить при сборке." : "";
      const row: SpecItem = {
        name:`${Math.abs(dz) > 0.1 ? "Вставка с перепадом высоты" : "Прямая вставка"} DN${fittings.branchDn} · ${side === "suction" ? "всас" : "напор"} · контур 2`,
        position:`elevation-${side}-${groups.size+1}`, section:side, generatedBy:"station", assemblyRole:`secondary-elevation-${side}-${groups.size+1}`,
        quantity:1, unit:"шт.", price, details:`От коллектора к насосу · ${Math.abs(dz) > 0.1 ? (dz < 0 ? "вниз " : "вверх ") + display(Math.abs(dz)) + " мм" : "по горизонтали"} · PN${fittings.pn}`,
        description:[endNote,stubTrimMm > 0 && `Укоротить патрубок коллектора на ${display(stubTrimMm)} мм.`].filter(Boolean).join(" "),
        technicalNotes:issues, status:issues.length ? "clarify" : "selected", technicalStatus:issues.length ? "incomplete" : "ready",
        elevationInsertion:{version:1,circuit:2,side,pumpIds:[pumpId],route,fittings,parts,stubTrimMm},
      };
      groups.set(key,row);
    }
    for (let index=0; index<pumpCount(contour); index++) {
      const id = `pump-2-${contour.pumpId ?? project.station.secondaryPumpId}-${index}`, endpoint = branchEnds.get(id);
      const dz = endpoint?.deltaZMm ?? -(differences[side] ?? 0);
      if (endpoint ? insertAt(endpoint) : Math.abs(dz) > 0.1) add(id,endpoint,dz);
    }
    rows.push(...groups.values());
    const original = card.calculation;
    if (!installed || !original) continue;
    const adjusted = reallocateElevationCollectorTerminals(original,{2:installed},config,{
      1:-outwardMm * direct.filter(e => e.circuit === 1).length, 2:totalTrim - outwardMm * direct.filter(e => e.circuit === 2).length},
      blank ? {original:blank, fittings, cutMm} : undefined);
    if (adjusted === original && !outwardMm) continue;
    const index = rows.findIndex(r=>r.option === (side === "suction" ? "suctionCollector" : "dischargeCollector"));
    if (index < 0) continue;
    const row = rows[index], removedRub = original.subtotal - adjusted.subtotal;
    rows[index] = {...row, price:row.price == null || adjusted.price === null ? null : row.price - removedRub,
      elevationCollectorAdjustment:{originalPrice:row.price ?? null, removedRub, bom:adjusted.bom, outwardMm, directPumpIds:direct.map(e=>e.pumpId)}};
  }
  return withRows();
}
