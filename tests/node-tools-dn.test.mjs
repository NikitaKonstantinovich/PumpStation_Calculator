import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTs } from "./load-ts.mjs";

const runtime = await loadTs(new URL("../app/node-tools/dn-runtime.ts", import.meta.url));
const { dnNodeTypes } = await loadTs(new URL("../app/node-tools/dn-nodes.ts", import.meta.url));
const { coreGetCircuitDnConfig } = await loadTs(new URL("../app/station-hydraulic-calculation.ts", import.meta.url));
const { DnCalculatorView } = await loadTs(new URL("../app/node-tools/dn-view.tsx", import.meta.url));
const { legacyBaseSnapshot } = await loadTs(new URL("../app/base-values.ts", import.meta.url));
const item = { variantId: "fixture:exact", modelId: "fixture:model", curveSetId: "curve", frequencyHz: 50, issues: [], provenance: {}, pump: { id: "fixture:exact", manufacturer: "Fixture", series: "F", group: "F", model: "F10", type: "vertical_multistage", power: 3, efficiency: null, nominalFlow: 10, minFlow: 0, maxFlow: 20, minHead: 10, maxHead: 30, price: null, priceCurrency: null, priceSource: null, source: "Exact fixture", drawing: null, curve: [[0,30],[10,20],[20,10]], medium: "water", selectable: true, active: true, frequencyHz: 50, inlet: { dn: 40, type: "flange", pressure_class: "PN25", maxInletPressure: 2 }, outlet: { dn: 32, type: "flange", pressure_class: "PN25" } } };
const snapshot = { id: "a".repeat(64), sourceId: "pump_catalog_v2", schemaVersion: "fixture/v1", status: "ready", sourceStatus: "draft", created: "2026-11-08T00:00:00Z", items: [item], issues: [] };
const context = { role: "admin", values: {}, defaults: {}, resources: { pump_catalog_v2: snapshot } };
const selection = { valid: true, stale: false, variantId: item.variantId, modelId: item.modelId, curveSetId: item.curveSetId, snapshotId: snapshot.id, requestKey: "confirmed", message: "Подтверждено" };
const main = { flowRate: 20, head: 25, workingPumpCount: 2, reservePumpCount: 1, medium: "water" };
const settings = { stationType: "utility", main, secondary: null, inletHead: 10, usdRate: 85, cnyRate: 13, discount_cnp: 45, discount_aquastrong: 55 };
const request = { flowRate: 20, head: 25, workingPumpCount: 2, medium: "water", staticHead: 4 };
const baseSettings = legacyBaseSnapshot();
const values = { settings, request, item, selection, overrides: {}, baseSettings };
const types = new Map(dnNodeTypes().map(type => [type.operation,type]));
function run(operation, input) { const type = types.get(operation); return runtime.executeDnOperation({ id: operation, operation, fields: type.fields, expressions: {}, links: [], values: {} }, { ...Object.fromEntries(type.fields.map(field => [field.key,field.initial])), ...input }, context); }
function result(extra = {}, ctx = context) { const c = runtime.buildDnContext({ ...values,...extra },ctx); return runtime.buildDnResult(c,runtime.calculateDnCircuit(c),runtime.calculateDnCircuit(c,true)); }

test("node DN passes the project frame choice to the specification inputs", () => {
  const explicit = result({settings:{...settings,bentFrameThickness:"3"}});
  assert.equal(explicit.project.entities["station-settings"].bentFrameThickness,"3");
  assert.equal(result({settings:{...settings,bentFrameThickness:"auto"}}).project.entities["station-settings"].bentFrameThickness,undefined);
  assert.deepEqual(explicit.primary,result().primary);
});

test("node DN preserves first-workspace circuit calculation, independent collector sizing, PN and velocities", () => {
  const before = JSON.stringify(values), data = result();
  assert.equal(data.context.status,"ready"); assert.equal(data.primary.stationFlow,20); assert.equal(data.primary.pumpFlow,10); assert.equal(data.primary.totalPumpCount,3);
  assert.equal(data.primary.values.suctionValveDn,40); assert.equal(data.primary.values.dischargeValveDn,32);
  const legacy = runtime.withDnPrimitives(() => coreGetCircuitDnConfig(data.context.effectiveEntity,data.context.input,data.context.settings,false,item.pump));
  const { speeds, ...actual } = data.primary; assert.deepEqual(actual,legacy);
  assert.deepEqual(Object.keys(speeds).sort(), ["dischargeValveDn", "suctionValveDn"]);
  assert(data.collectors.speeds.suctionCollectorDn.velocity > 0); assert.equal(data.context.input.staticHead,4);
  const manual = result({ overrides: { suctionCollectorDn: 150, dischargeCollectorDn: 200, suctionValveDn: 65, dischargeValveDn: 80, connectionType: "flanged", pn: 25, collectorMaterial: "st20" } });
  assert.equal(manual.collectors.suctionCollectorDn,150); assert.equal(manual.collectors.dischargeCollectorDn,200); assert.equal(manual.primary.values.suctionValveDn,65); assert.equal(manual.primary.pn,25); assert.equal(manual.context.entity.collectorMaterial,"st20");
  assert.equal(manual.project.entities["station-dn"].pn,25); assert.equal(JSON.stringify(values),before);
  assert.deepEqual(JSON.parse(JSON.stringify(data)),data);
});

test("exceeded collector and valve speeds remain warnings with a distinct advisory code", () => {
  const data = result({overrides:{suctionCollectorDn:20,dischargeCollectorDn:20,suctionValveDn:20,dischargeValveDn:20}});
  const exceeded = data.issues.filter(issue => issue.code === "velocity-exceeded");
  assert.equal(exceeded.length,4);
  assert(exceeded.every(issue => issue.severity === "warning" && issue.message.includes("скорость выше допустимой")));
  assert([...Object.values(data.collectors.speeds), ...Object.values(data.primary.speeds)].every(speed => !speed.valid));
  assert(data.issues.filter(issue => !issue.message.includes("скорость выше допустимой")).every(issue => issue.code !== "velocity-exceeded"));
});

test("both circuits retain separate pump, nozzle, flow and pressure rules", () => {
  const secondItem = structuredClone(item); secondItem.variantId = secondItem.pump.id = "fixture:second"; secondItem.modelId = "model2"; secondItem.pump.inlet = { dn: 25,type: "thread",pressure_class:"PN16" }; secondItem.pump.outlet = { dn:20,type:"thread",pressure_class:"PN16" };
  const secondary = { flowRate:3,head:20,workingPumpCount:1,reservePumpCount:0,medium:"water" };
  const ctx = { ...context,resources:{pump_catalog_v2:{...snapshot,items:[item,secondItem]}} };
  const data = result({ settings:{...settings,stationType:"combined",secondary}, secondaryItem:secondItem,secondarySelection:{...selection,variantId:secondItem.variantId,modelId:secondItem.modelId},secondaryRequest:{...secondary,staticHead:0}},ctx);
  assert.equal(data.primary.forcedFlanged,true); assert.equal(data.secondary.stationFlow,3); assert.equal(data.secondary.suction.locked,true); assert.equal(data.secondary.values.secondarySuctionValveDn,25); assert.equal(data.secondary.values.secondaryDischargeValveDn,20);
  assert.equal(data.project.station.secondaryPumpId,secondItem.variantId); assert.equal(data.project.entities["system-input-2"].selectedPumpId,secondItem.variantId); assert.equal(data.pumps.length,2);
});

test("two-circuit DN form shows one pair of headers and separate valve controls for each circuit", () => {
  const secondary = { ...main, flowRate: 80, workingPumpCount: 4 };
  const dual = { ...settings, stationType: "combined", main: { ...main, flowRate: 50 }, secondary };
  const data = result({ settings: dual, item: undefined, request: undefined });
  assert.equal(data.collectors.flow, 80);
  const html = renderToStaticMarkup(createElement(DnCalculatorView, { view: { dn: data }, disabled: false, change() {} }));
  assert.equal((html.match(/aria-label="Ду: Всасывающий коллектор"/g) ?? []).length, 1);
  assert.equal((html.match(/aria-label="Ду: Напорный коллектор"/g) ?? []).length, 1);
  assert.equal((html.match(/aria-label="Ду: [^"]*Арматура на/g) ?? []).length, 4);
  assert.match(html, /Расчётный расход · 80 м³\/ч/);
  assert.deepEqual(data.primary.rows.map(r => r.flow), [25, 25]);
  assert.deepEqual(data.secondary.rows.map(r => r.flow), [20, 20]);

  const simultaneous = { ...dual, combinedCircuitsSimultaneous: true };
  const oldPair = { suctionCollectorDn: 100, secondarySuctionCollectorDn: 125, dischargeCollectorDn: 100, secondaryDischargeCollectorDn: 125, secondaryDischargeValveDn: 50 };
  const migrated = result({ settings: simultaneous, overrides: oldPair });
  assert.equal(migrated.collectors.flow, 130);
  assert.equal(migrated.collectors.suctionCollectorDn, 200);
  assert.equal(migrated.collectors.dischargeCollectorDn, 200);
  assert.equal(migrated.context.entity.secondaryDischargeValveDn, 50);
  assert.equal(Object.hasOwn(migrated.project.entities["station-dn"], "secondarySuctionCollectorDn"), false);
  const missing = result({ settings: { ...dual, secondary: { ...secondary, flowRate: null } } });
  assert.equal(missing.collectors.flow, null);
  assert.equal(missing.collectors.suctionCollectorDn, null);
  assert.deepEqual(missing.collectors.speeds, {});
});

test("collector and valve limits affect only their DN recommendations and warnings", () => {
  const limit = value => [{fromDn: 1, toDn: null, limit: value}];
  const withRules = (collectors, valves) => {
    const applied = legacyBaseSnapshot();
    applied.values.velocity = {collectors: limit(collectors), valves: limit(valves)};
    return applied;
  };
  const baseline = result({item:undefined,baseSettings:withRules(2,2)});
  const strictCollectors = result({item:undefined,baseSettings:withRules(1,2)});
  const strictValves = result({item:undefined,baseSettings:withRules(2,1)});
  assert.ok(strictCollectors.collectors.suctionCollectorDn > baseline.collectors.suctionCollectorDn);
  assert.equal(strictCollectors.primary.values.suctionValveDn, baseline.primary.values.suctionValveDn);
  assert.equal(strictValves.collectors.suctionCollectorDn, baseline.collectors.suctionCollectorDn);
  assert.ok(strictValves.primary.values.suctionValveDn > baseline.primary.values.suctionValveDn);
  assert.equal(strictCollectors.resetOverrides.suctionCollectorDn, null);

  const manual = result({baseSettings:withRules(1,4),overrides:{suctionCollectorDn:65,suctionValveDn:40}});
  assert.equal(manual.collectors.suctionCollectorDn,65);
  assert.equal(manual.primary.values.suctionValveDn,40);
  assert.equal(manual.collectors.speeds.suctionCollectorDn.limit,1);
  assert.equal(manual.collectors.speeds.suctionCollectorDn.valid,false);
  assert.equal(manual.primary.speeds.suctionValveDn.limit,4);
  assert.equal(manual.primary.speeds.suctionValveDn.valid,true);
});

test("at 150 cubic metres per hour published valve speeds recalculate automatic DN and keep manual DN", () => {
  const baseSettings = legacyBaseSnapshot();
  const collectorRules = baseSettings.values.velocity;
  baseSettings.values.velocity = {
    collectors: collectorRules,
    valves: collectorRules.map((rule, index) => ({ ...rule, limit: index ? 3.2 : 2.6 })),
  };
  const flow = {...main, flowRate:150, workingPumpCount:1};
  const endSuction = {...item, pump:{...item.pump, type:"end_suction"}};
  const ctx = {...context, resources:{pump_catalog_v2:{...snapshot, items:[endSuction]}}};
  const inputs = {settings:{...settings, main:flow}, request:{...flow, staticHead:0}, item:endSuction, overrides:{connectionType:"flanged"}};
  const old = result(inputs, ctx).primary;
  const {primary: fresh, collectors} = result({...inputs, baseSettings}, ctx);
  assert.equal(old.values.suctionValveDn, 200);
  assert.equal(fresh.values.suctionValveDn, 150);
  assert.equal(fresh.values.dischargeValveDn, 150);
  assert.equal(collectors.suctionCollectorDn, 200);
  assert.equal(collectors.speeds.suctionCollectorDn.limit, 2);
  assert.equal(fresh.speeds.suctionValveDn.limit, 2.6);
  assert.equal(fresh.speeds.suctionValveDn.valid, true);
  const manual = result({...inputs, baseSettings, overrides:{...inputs.overrides, suctionValveDn:200}}, ctx).primary;
  assert.equal(manual.values.suctionValveDn, 200);
  assert.equal(manual.speeds.suctionValveDn.limit, 2.6);
});

test("source nozzle data stays incomplete without a legacy fallback and manual overrides follow exact pump identity", () => {
  const incomplete = structuredClone(item); incomplete.pump.inlet = {dn:40}; incomplete.pump.outlet = {};
  const ctx = {...context,resources:{pump_catalog_v2:{...snapshot,items:[incomplete]}}};
  const data = result({item:incomplete},ctx);
  assert.equal(data.context.effectiveEntity.pumpSuctionPort.dn,40); assert.equal(data.context.effectiveEntity.pumpSuctionPort.connection,null); assert.equal(data.context.effectiveEntity.pumpDischargePort.dn,null); assert(data.primary.suction.errors.some(message => message.includes("тип соединения")));
  const manual = { pumpId:item.variantId,dn:50,connection:"flanged",maxPressure:16,source:"user" };
  const overridden = result({item:incomplete,overrides:{pumpSuctionPort:manual}},ctx);
  assert.equal(overridden.primary.suction.port.dn,50); assert.equal(overridden.primary.suction.errors.length,0);
  const previous = result({item:incomplete,overrides:{pumpSuctionPort:{...manual,pumpId:"old"}}},ctx);
  assert.equal(previous.context.effectiveEntity.pumpSuctionPort.dn,40); assert.equal(previous.context.effectiveEntity.pumpSuctionPort.connection,null);
});

test("threaded nozzles use nominal DN from the exact thread designation while preserving source data", () => {
  const p = structuredClone(item.pump);
  p.inlet = { dn:null,connection_type:"threaded",thread_designation:'G2',pn_nominal_bar:10,source_id:"exact-inlet" };
  p.outlet = { dn:null,connection_type:"threaded",thread_designation:'G 1 1/4"',source_id:"exact-outlet" };
  const before = JSON.stringify(p), inlet = runtime.dnSourcePort(p,"inlet"), outlet = runtime.dnSourcePort(p,"outlet");
  assert.equal(inlet.dn,50);assert.equal(outlet.dn,32);assert.equal(inlet.connection,"threaded");
  assert.equal(inlet.thread,"G2");assert.equal(inlet.dnFromThread,true);assert.equal(inlet.source,"exact-inlet");
  assert.equal(inlet.maxPressure,10);assert.equal(outlet.maxPressure,null);assert.equal(inlet.maxInletPressure,null);
  assert.equal(JSON.stringify(p),before);
  for (const [raw,dn] of [['G 1"',25],['G1¼',32],['1 1/2"',40],['G1½',40],['2″',50],['Rp 3/4',20],['R1/2',15]]) {
    p.inlet.thread_designation=raw;assert.equal(runtime.dnSourcePort(p,"inlet").dn,dn,raw);
  }
  for (const raw of ['G1 / G2','NPT2','DN50','50 мм','G5','G2 неизвестно','']) {
    p.inlet.thread_designation=raw;assert.equal(runtime.dnSourcePort(p,"inlet").dn,null,raw);
  }
  p.inlet = {connection_type:"threaded",connection_designation:'G2'};
  assert.equal(runtime.dnSourcePort(p,"inlet").dn,50);
  p.inlet.thread_designation='G1 / G2';assert.equal(runtime.dnSourcePort(p,"inlet").dn,null);
  p.inlet = {dn:40,connection_type:"threaded",thread_designation:'G2'};
  assert.equal(runtime.dnSourcePort(p,"inlet").dn,40);assert.equal(runtime.dnSourcePort(p,"inlet").dnFromThread,false);
});

test("a thread annotation on a flanged or unknown nozzle never supplies DN without selecting threaded", () => {
  for(const connection_type of ["flanged","flange","",undefined]) {
    const p={...item.pump,inlet:{connection_type,thread_designation:"G2"}};
    assert.equal(runtime.dnSourcePort(p,"inlet").dn,null);
    assert.equal(runtime.dnSourcePort(p,"inlet","threaded").dn,50);
    assert.equal(runtime.dnSourcePort(p,"inlet","flanged").dn,null);
    assert.equal(runtime.dnSourcePort(p,"inlet",null).dn,null);
  }
});

test("both circuits propagate threaded DN to valve sizing; manual sizes, connection changes and resets remain independent", () => {
  const horizontal = structuredClone(item);
  horizontal.pump.type="horizontal_multistage";
  horizontal.pump.inlet={connection_type:"threaded",thread_designation:"G2",pn_nominal_bar:16};
  horizontal.pump.outlet={connection_type:"threaded",thread_designation:'1 1/4"',pn_nominal_bar:16};
  const secondary=structuredClone(horizontal);secondary.variantId=secondary.pump.id="second";secondary.modelId="model2";
  secondary.pump.inlet.thread_designation="G1";secondary.pump.outlet.thread_designation="G1½";
  const ctx={...context,resources:{pump_catalog_v2:{...snapshot,items:[horizontal,secondary]}}};
  const input={...values,item:horizontal,settings:{...settings,stationType:"combined",secondary:main},secondaryItem:secondary,secondaryRequest:request,secondarySelection:{...selection,variantId:"second",modelId:"model2"}};
  const data=result(input,ctx);
  assert.equal(data.primary.suction.port.dn,50);assert.equal(data.primary.discharge.port.dn,32);
  assert.equal(data.primary.values.suctionValveDn,50);assert.equal(data.primary.values.dischargeValveDn,32);
  assert.equal(data.secondary.values.secondarySuctionValveDn,25);assert.equal(data.secondary.values.secondaryDischargeValveDn,40);
  assert(!data.primary.suction.errors.some(message=>message.includes("Укажите DN")));
  const overrides={pumpSuctionPort:{pumpId:horizontal.variantId,dn:null,connection:"flanged",source:"user"}};
  const flangedWithoutDn=result({...input,overrides},ctx);
  assert.equal(flangedWithoutDn.context.effectiveEntity.pumpSuctionPort.dn,null);
  assert.equal(flangedWithoutDn.primary.suction.port,null);
  overrides.pumpSuctionPort.connection="threaded";
  assert.equal(result({...input,overrides},ctx).primary.suction.port.dn,50);
  overrides.pumpSuctionPort.dn=65;
  assert.equal(result({...input,overrides},ctx).primary.suction.port.dn,65);
  overrides.pumpSuctionPort.connection="flanged";
  assert.equal(result({...input,overrides},ctx).primary.suction.port.dn,65);
  assert.equal(result({...input,overrides:{pumpSuctionPort:null}},ctx).primary.suction.port.dn,50);
  overrides.pumpSuctionPort.pumpId="another-pump";
  assert.equal(result({...input,overrides},ctx).primary.suction.port.dn,50);
});

test("stale and tampered pump selections cannot supply station identities or source ports", () => {
  for(const extra of [{selection:{...selection,stale:true}},{selection:{...selection,modelId:"other"}},{selection:{...selection,snapshotId:"b".repeat(64)}},{item:{...item,pump:{...item.pump,inlet:{dn:1200,type:"flange"}}}}]) {
    const data=result(extra); assert.equal(data.pumps.length,0); assert.equal(data.project.station.selectedPumpId,undefined); assert.equal(data.context.effectiveEntity.pumpSuctionPort,null); assert(data.issues.length > 0);
  }
  const mismatched = result({request:{...request,flowRate:999}}); assert.equal(mismatched.context.status,"empty"); assert.equal(mismatched.primary,null);
  assert.equal(result({settings:{...settings,main:{...main,workingPumpCount:0}}}).context.status,"empty");
  assert.equal(result({settings:{...settings,main:{...main,reservePumpCount:1.5}}}).primary,null);
  assert.equal(result({settings:{...settings,main:{...main,medium:null}}}).primary,null);
  assert.equal(result({request:null}).primary,null);
  assert.equal(result({request:{...request,staticHead:null}}).primary,null);
});

test("DN stages and view carry editable bindings and reset data without coupling to a workspace", () => {
  const c=run("station.dnContext",values).context,primary=run("station.dnCircuit",{context:c}).circuit;
  const data=run("station.dnResult",{context:c,primary}).value;
  const binding={key:"dn",node:"dn-parameter",value:{},active:true,editable:true,mode:"user",permission:"all",origin:"user",field:{key:"dn",kind:"object",meaning:"dnOverrides",name:"Настройки DN",unit:"",direction:"input"}};
  const view=run("ui.dnCalculator",{data,binding}).value;
  assert.equal(view.kind,"dn-calculator");assert.equal(view.binding,binding);assert.equal(view.dn,data);assert.equal(data.resetOverrides.pn,16);assert.equal(data.resetOverrides.collectorMaterial,"aisi304");
  assert.equal(data.project.entities["station-spec"].items.length,0);assert.equal(data.project.workspace.windows.length,0);
  assert.throws(()=>runtime.normalizeDnOverrides({pn:99}),/Недопустимое/);assert.throws(()=>runtime.normalizeDnOverrides({suctionValveDn:-1}),/DN/);
});

test("shared hydraulic options inherit settings until an explicit upstream override is connected",()=>{
  const inherited={products:{"suction:plug":"existing"},hoseLengthMm:600};
  assert.deepEqual(result({settings:{...settings,hydraulicOptions:inherited},hydraulicOptions:null}).context.settings.hydraulicOptions,inherited);
  const options={products:{"suction:plug":"replacement","untrusted:role":"ignored"},hoseLengthMm:800};
  const data=result({settings:{...settings,hydraulicOptions:inherited},hydraulicOptions:options});
  assert.deepEqual(data.project.entities["station-settings"].hydraulicOptions,{products:{"suction:plug":"replacement"},hoseLengthMm:800});
  assert.deepEqual(inherited,{products:{"suction:plug":"existing"},hoseLengthMm:600});
});
