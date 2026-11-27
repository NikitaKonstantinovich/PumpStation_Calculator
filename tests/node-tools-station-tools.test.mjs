import assert from "node:assert/strict";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";
import { addPumpProductFixture } from "./fixtures/pump-product.mjs";
import { resources as engineering } from "./fixtures/station-specification.mjs";

const base=new URL("../app/",import.meta.url);
const { initialTools }=await loadTs(new URL("node-tools/factory.ts",base));
const { prepareDocument }=await loadTs(new URL("node-tools/authoring.ts",base));
const { addStationTool,stationToolSources }=await loadTs(new URL("node-tools/station-tools.ts",base));
const { addElectricalKit, electricalKitDraft, stationPublicationDocument } = await loadTs(new URL("node-tools/specification-work-tool.ts", base));
const { compileTools }=await loadTs(new URL("node-tools/compiler.ts",base));
const { evaluateProduct }=await loadTs(new URL("node-tools/runtime.ts",base));
const { applyParameterWrites }=await loadTs(new URL("node-tools/form-actions.ts",base));
const { legacyBaseSnapshot }=await loadTs(new URL("base-values.ts",base));
const { defaultDnOverrides }=await loadTs(new URL("node-tools/dn-runtime.ts",base));
const { useStandardPumpSpacing }=await loadTs(new URL("node-tools/spacing-upgrade.ts",base));
const {connectWorkspaceControls,addProductGeometry}=await loadTs(new URL("node-tools/workspace-upgrade.ts",base));
const {addComponentMassTool}=await loadTs(new URL("node-tools/component-masses-upgrade.ts",base));

const cabinetConnections=await loadTs(new URL("node-tools/cabinet-connections.ts",base));

function fixture(){
  const doc=addPumpProductFixture(prepareDocument(initialTools())),root=doc.diagrams.find(g=>g.id===doc.product.root);
  root.nodes.find(n=>n.id==="settings").name="Исходные параметры объекта";
  root.nodes.find(n=>n.id==="pumpFixture").name="Мой подбор";
  return doc;
}
function chain(){
  const original=fixture(),dn=addStationTool(original,"dn",{settingsId:"settings",selectionId:"pumpFixture"}),collectors=addStationTool(dn.document,"collectors",{dnId:dn.id}),spec=addStationTool(collectors.document,"specification",{collectorsId:collectors.id});
  return {original,dn,collectors,spec,program:compileTools(spec.document,"station-fixture-v1")};
}
const pump={id:"node-exact",manufacturer:"Fixture",series:"F",group:"F",model:"F20",execution:"F20 exact",type:"vertical_multistage",power:3,efficiency:null,nominalFlow:10,minFlow:0,maxFlow:20,minHead:10,maxHead:30,price:1000,priceCurrency:"RUB",priceKind:"net",priceSource:"fixture",source:"exact fixture",drawing:null,curve:[[0,30],[10,20],[20,10]],frequencyHz:50,medium:"water",selectable:true,active:true,inletDn:50,outletDn:40,inlet:{dn:50,connection_type:"flanged",pn_nominal_bar:16},outlet:{dn:40,connection_type:"flanged",pn_nominal_bar:16}};
const snapshot={sourceId:"pump_catalog_v2",id:"a".repeat(64),schemaVersion:"fixture/v1",sourceStatus:"test",status:"ready",created:"2026-11-08T00:00:00Z",items:[{modelId:"model",variantId:pump.id,curveSetId:"qh",frequencyHz:50,pump,issues:[],provenance:{}}],issues:[]};
const baseSettings=legacyBaseSnapshot(),stationCatalog={sourceId:"station_catalog",id:"b".repeat(64),components:engineering.components,cabinets:engineering.cabinets,smartCabinets:engineering.smartCabinets,collectorCatalog:engineering.components.collectorCatalog,baseSettings};
const settings={stationType:"utility","main.flowRate":10,"main.head":20,"main.workingPumpCount":1,"main.reservePumpCount":1};
function contexts(program,role="admin"){
  return Object.fromEntries(program.tools.map(tool=>[tool.id,{role,defaults:{usdRate:85,cnyRate:13,discount_cnp:0,discount_aquastrong:0,discount_onis:0,discount_vandjord:0,discount_wellmix:0},values:tool.id==="settings"?settings:{},resources:{pump_catalog_v2:snapshot,station_catalog:stationCatalog}}]));
}
function selectedContexts(program,role="admin"){
  const ctx=contexts(program,role),result=evaluateProduct(program,"pumpFixture",ctx),selection=result.trace["pumpFixture/checkSelection"].outputs.selection;
  ctx.pumpFixture.values={selectedPump:{variantId:pump.id,snapshotId:selection.snapshotId,requestKey:selection.requestKey}};
  return ctx;
}
const findView=(view,kind)=>view?.kind===kind?view:view?.children?.map(child=>findView(child,kind)).find(Boolean);

test("mass tool is a visible, idempotent specification dependent; notice policy remains in graph",()=>{
 const {spec}=chain(),before=structuredClone(spec.document),added=addComponentMassTool(spec.document,spec.id);
 assert.deepEqual(spec.document,before);assert.deepEqual(addComponentMassTool(added.document,spec.id),added);
 const program=compileTools(added.document,"masses-fixture-v1"),ctx=selectedContexts(program),mass=evaluateProduct(program,added.id,ctx),s=evaluateProduct(program,spec.id,ctx);
 const physicalItems=findView(s.view,"specification").specification.items.filter(item=>!["labor","markup","other"].includes(item.section));
 assert(findView(mass.view,"component-masses"));assert.equal(mass.value.rows.length,physicalItems.length);
 assert.deepEqual(findView(s.view,"specification").specification.noticePolicy,{tankValveArticle:false,frameAnchorDiameters:false});
 assert.equal(program.tools.find(t=>t.id===added.id).workspaceVisible,true);
 assert.deepEqual(mass.issues.filter(i=>i.severity==="error"),[]);
 const signature=rows=>rows.map(r=>[r.name,r.quantity,r.equipmentId??null]);
 assert.deepEqual(signature(mass.value.rows),signature(physicalItems.map(r=>({...r,equipmentId:undefined}))));
});

test("window flags reach DN, collectors and specification; disabled geometry skips composition and re-enable uses current values",()=>{
  const {spec,dn,collectors}=chain();connectWorkspaceControls(spec.document,"settings");
  const doc=addProductGeometry(spec.document,"settings",spec.id),program=compileTools(doc,"window-flags-v1");
  assert.equal(addProductGeometry(doc,"settings",spec.id),doc,"explicit addition is idempotent");
  const geometry=program.tools.find(t=>program.plans[t.id].steps.some(s=>s.id.startsWith(t.id+"/")&&s.operation==="ui.stationGeometry")).id;
  const ctx=selectedContexts(program);ctx.settings.values={...ctx.settings.values,pressureChecksEnabled:false,geometryEnabled:false,inletHead:200};
  const disabled=evaluateProduct(program,geometry,ctx);assert.equal(findView(disabled.view,"station-geometry").enabled,false);
  assert(!Object.keys(disabled.trace).some(id=>id.startsWith(spec.id+"/")),"disabled geometry does not evaluate the specification branch");
  const d=evaluateProduct(program,dn.id,ctx),c=evaluateProduct(program,collectors.id,ctx),s=evaluateProduct(program,spec.id,ctx);
  assert.equal(d.value.primary.suction.inletPressureCheck,null);assert.equal(d.value.primary.values.suctionValveDn,50);assert.equal(c.value.project.entities["station-settings"].pressureChecksEnabled,false);
  assert.equal(s.value.project.entities["station-settings"].pressureChecksEnabled,false);assert(s.value.project.entities["station-spec"].items.some(item=>item.option==="primaryPump"));
  ctx.settings.values={...ctx.settings.values,geometryEnabled:true};
  const on=findView(evaluateProduct(program,geometry,ctx).view,"station-geometry");assert(on.geometry);assert.equal(on.geometry.project.entities["station-settings"].geometryEnabled,true);assert.equal(on.geometry.project.entities["station-settings"].inletHead,200);
  ctx.settings.values={...ctx.settings.values,geometryEnabled:false,pressureChecksEnabled:true,inletHead:10};
  const restored=evaluateProduct(program,dn.id,ctx);assert(restored.value.primary.suction.inletPressureCheck);assert.equal(restored.value.primary.suction.inletPressureCheck.status,"unknown-limit","missing passport pressure limit is checked again, never marked passed");
  ctx.settings.values.geometryEnabled=true;
  assert.equal(findView(evaluateProduct(program,geometry,ctx).view,"station-geometry").geometry.project.entities["station-settings"].inletHead,10);
});

test("the 3D tool opens a saved separate cabinet scene and keeps an editable model binding", () => {
  const { spec } = chain();
  connectWorkspaceControls(spec.document, "settings");
  const document = addProductGeometry(spec.document, "settings", spec.id);
  const program = compileTools(document, "saved-geometry-v1");
  const geometry = program.tools.find(tool => tool.name === "3D-модель установки").id;
  const ctx = selectedContexts(program);
  ctx.settings.values = { ...ctx.settings.values, geometryEnabled: true, cabinetSeparate: true };

  const savedModel = {
    kind: "model", view: { rotation: 0, zoom: 1 },
    editor: {
      version: 1, selectedId: "frame-cabinet",
      assembly: { version: 1, sourceFingerprint: "", components: [
        { id: "pump-1", kind: "pump", position: [250, 0, 0], rotation: [0, 0, 0] },
        { id: "frame-cabinet", kind: "equipment", position: [2200, 0, 500], rotation: [0, 0, 0] },
      ] },
    },
  };
  ctx[geometry].values = { modelState: savedModel };
  ctx[geometry].stored = structuredClone(ctx[geometry].values);
  const result = evaluateProduct(program, geometry, ctx);
  const view = findView(result.view, "station-geometry");
  const binding = result.bindings.find(b => b.toolId === geometry && b.key === "modelState");
  assert.equal(view.binding, binding);
  assert.equal(view.binding.editable, true);
  assert.deepEqual(binding.value, ctx[geometry].stored.modelState);
  assert.deepEqual(view.geometry.model.editor.assembly.components, [savedModel.editor.assembly.components[0]]);
  assert.equal(view.geometry.model.editor.selectedId, null);
});

test("explicit standard-spacing product edit reaches both collectors and preserves other nodes and historical graphs",()=>{
 const {spec,dn,collectors,program:old}=chain(),document=structuredClone(spec.document),before=JSON.stringify(spec.document);
 const edges=document.diagrams.map(g=>JSON.stringify(g.edges));
 assert.equal(useStandardPumpSpacing(document),2);assert.equal(useStandardPumpSpacing(document),0);
 assert.deepEqual(document.diagrams.map(g=>JSON.stringify(g.edges)),edges);assert.equal(JSON.stringify(spec.document),before);
 const program=compileTools(document,"width-rule-v1"),ctx=selectedContexts(program);
 const changedSnapshot=structuredClone(snapshot);changedSnapshot.items[0].pump.dimensions={overall_width:300};
 for(const context of Object.values(ctx))context.resources.pump_catalog_v2=changedSnapshot;
 const result=evaluateProduct(program,collectors.id,ctx);
 for(const side of ["suction","discharge"]){
  const circuit=result.value.entity[side].configuration.primary;
  assert.equal(circuit.spacingBase,450);assert.equal(circuit.spacing,450);assert.equal(circuit.spacingStatus,"confirmed");
 }
 assert.equal(evaluateProduct(program,dn.id,ctx).value.spacing.primary.spacing,450);
 assert.equal(evaluateProduct(old,dn.id,ctx).value.spacing.primary.spacing,null,"old publication still follows its pinned legacy rules");
});

test("station templates append editable graph stages and preserve prior nodes, wires and renamed sources",()=>{
  const {original,dn,collectors,spec,program}=chain();
  for(const graph of original.diagrams){const next=spec.document.diagrams.find(g=>g.id===graph.id);for(const node of graph.nodes)assert.deepEqual(next.nodes.find(n=>n.id===node.id),node);for(const edge of graph.edges)assert(next.edges.some(e=>JSON.stringify(e)===JSON.stringify(edge)));}
  assert.deepEqual(stationToolSources(spec.document).dn,[{id:dn.id,name:"Расчёт DN"}]);assert.deepEqual(stationToolSources(spec.document).collectors,[{id:collectors.id,name:"Конструктор коллекторов"}]);
  for(const id of [dn.id,collectors.id,spec.id])assert(program.product.dependencies[id].includes("settings"));
  assert(program.product.dependencies[collectors.id].includes(dn.id));assert(program.product.dependencies[spec.id].includes(collectors.id));
  const roundTrip=JSON.parse(JSON.stringify(spec.document));assert.doesNotThrow(()=>compileTools(roundTrip,"roundtrip"));
  assert.throws(()=>addStationTool(original,"collectors",{dnId:"settings"}),/выход/);
  const root=original.diagrams.find(g=>g.id===original.product.root),settingsNode=root.nodes.find(n=>n.id==="settings"),settingsType=original.types.find(t=>t.id===settingsNode.type);
  settingsType.fields.push({...settingsType.fields.find(f=>f.direction==="output"&&f.meaning==="record"),key:"ambiguous"});
  assert.throws(()=>addStationTool(original,"dn",{settingsId:"settings",selectionId:"pumpFixture"}),/один выход/);
});

test("confirmed selection drives DN, collectors and complete specification stages through real wires",()=>{
  const {program,dn,collectors,spec}=chain(),ctx=selectedContexts(program);
  const d=evaluateProduct(program,dn.id,ctx),c=evaluateProduct(program,collectors.id,ctx),s=evaluateProduct(program,spec.id,ctx);
  assert.equal(d.value.project.station.selectedPumpId,pump.id);assert.equal(d.value.primary.values.suctionValveDn,50);assert.equal(d.value.primary.values.dischargeValveDn,40);
  assert.equal(findView(d.view,"dn-calculator").binding.key,"dnOverrides");
  assert.equal(c.value.project.entities["station-dn"].pumpSuctionPort.pumpId,pump.id);assert.equal(c.value.entity.suction.configuration.primary.dn,50);
  assert(findView(c.view,"collector-constructor"));
  assert(s.value.project.entities["station-spec"].items.some(item=>item.option==="primaryPump"&&item.quantity===2));
  assert(findView(s.view,"specification"));assert(s.trace[spec.id+"/pumps"]);assert(s.trace[spec.id+"/cabinet"]);assert(s.trace[spec.id+"/frame"]);assert(s.trace[spec.id+"/lines"]);assert(s.trace[spec.id+"/options"]);assert(s.trace[spec.id+"/finalize"]);
  assert(!s.trace["pumpFixture/table"]);assert(!s.trace["settings/form"]);
});

test("старый черновик получает один скрытый инструмент с устойчивым ID при сохранении прежней публикации", async () => {
  const { boundaryType, syncInstrument } = await loadTs(new URL("node-tools/visualization-tools.ts", base));
  const { questionnaireDocument } = await loadTs(new URL("node-tools/questionnaire.ts", base));
  const { spec, program } = chain(), document = structuredClone(spec.document);
  const kit = program.tools.find(t => t.name === "Сборочный комплект электрики");
  const root = document.diagrams.find(g => g.id === document.product.root);
  const graph = document.diagrams.find(g => g.id === spec.diagram);
  const beforeKit = graph.edges.find(e => e.to === "result" && e.input === "electricalInput");
  const afterKit = graph.edges.find(e => e.from === "source" && e.out === "electricalResult");
  graph.edges = graph.edges.filter(e => e !== beforeKit && e !== afterKit);
  graph.edges.push({ ...beforeKit, to: afterKit.to, input: afterKit.input });
  for (const [side, field] of [["source", "electricalResult"], ["result", "electricalInput"]]) {
    const boundary = boundaryType(document, graph, side);
    boundary.fields = boundary.fields.filter(f => f.key !== field);
  }
  syncInstrument(document, graph);
  root.nodes = root.nodes.filter(n => n.id !== kit.id);
  root.edges = root.edges.filter(e => e.from !== kit.id && e.to !== kit.id);
  document.diagrams = document.diagrams.filter(g => g.id !== kit.diagram);
  document.types = document.types.filter(t => t.id !== kit.diagram && !t.id.startsWith(kit.diagram + ".") && t.operation !== "electrical.selectKit");
  root.nodes.find(n => n.id === "settings").name = "Опросный лист";
  const parameter = "pumpCableLengthM", survey = document.diagrams.find(g => g.nodes.some(n => n.id === parameter));
  const removed = new Set([parameter, "field_" + parameter, "field_" + parameter + "_visible"]);
  survey.nodes = survey.nodes.filter(n => !removed.has(n.id));
  survey.edges = survey.edges.filter(e => !removed.has(e.from) && !removed.has(e.to));
  document.types = document.types.filter(t => t.parameter?.key !== parameter);
  const record = document.types.find(t => t.operation === "object" && t.fields.some(f => f.key === parameter));
  record.fields = record.fields.filter(f => f.key !== parameter);
  for (const output of record.fields) if (output.shape) output.shape = output.shape.filter(f => f.key !== parameter);
  const old = compileTools(questionnaireDocument(document, false), "before-electrical-kit"), original = structuredClone(document);
  const upgraded = electricalKitDraft(document);
  assert.deepEqual(document, original);
  assert.deepEqual(electricalKitDraft(original), upgraded);
  assert.equal(electricalKitDraft(upgraded), upgraded);
  const next = compileTools(upgraded, "with-electrical-kit");
  assert.equal(next.tools.filter(t => t.id === kit.id && t.workspaceVisible === false).length, 1);
  const bindings = p => {
    const ctx = selectedContexts(p);
    ctx.settings.values = { ...ctx.settings.values, cabinetSeparate: true };
    return evaluateProduct(p, "settings", ctx).bindings;
  };
  assert(!bindings(old).some(b => b.key === parameter));
  assert(bindings(next).some(b => b.key === parameter && b.field.required));
  const rows = p => evaluateProduct(p, spec.id, selectedContexts(p)).value.project.entities["station-spec"].items;
  assert(!rows(old).some(i => i.option === "externalElectrical"));
  assert(rows(next).some(i => i.name === "КУП КУП2603-И" && i.quantity === 1));
  const effective = stationPublicationDocument(document), pinned = compileTools(effective, old.version);
  assert.equal(stationPublicationDocument(effective), effective);
  assert.equal(stationPublicationDocument(upgraded), upgraded);
  assert.deepEqual(document, original);
  assert.deepEqual(pinned.tools.map(t => t.id), old.tools.map(t => t.id));
  assert(bindings(pinned).some(b => b.key === parameter));
  const electrical = rows => rows.filter(i => i.option === "externalElectrical");
  assert.deepEqual(electrical(rows(pinned)), electrical(rows(next)));
  const table = findView(evaluateProduct(pinned, spec.id, selectedContexts(old)).view, "specification").specification;
  assert(electrical(table.items).length > 0 && electrical(table.items).every(i => i.position.startsWith("05.")));
  assert.equal(table.items.find(i => i.name === "Кабель ВВГнг(А)-LS 4×1,5").quantity, 4);
});

test("опросный лист управляет скрытым электрокомплектом и длиной в итоговой спецификации", () => {
  const { program, spec } = chain(), ctx = selectedContexts(program);
  const kit = program.tools.find(tool => tool.name === "Сборочный комплект электрики");
  assert(kit && kit.workspaceVisible === false && kit.enabled !== false);
  assert.deepEqual(addElectricalKit(spec.document, spec.id).document, spec.document);
  const draft = electricalKitDraft(spec.document);
  assert.equal(draft.diagrams.find(g => g.id === draft.product.root).nodes.filter(n => n.id === kit.id).length, 1);
  assert.equal(electricalKitDraft(draft), draft);
  const setting = () => evaluateProduct(program, "settings", ctx);
  const field = result => result.view.children.find(v => v.label === "Комплектация").children.find(v => v.children?.[0]?.binding?.key === "pumpCableLengthM");
  const calculation = () => evaluateProduct(program, spec.id, ctx).value.project;
  assert.equal(field(setting()).visible, false);
  assert(!setting().issues.some(i => i.key === "pumpCableLengthM"));
  assert.equal(calculation().entities["station-spec"].items.find(i => i.name === "Кабель ВВГнг(А)-LS 4×1,5").quantity, 4);
  ctx.settings.values = { ...ctx.settings.values, cabinetSeparate: true };
  assert.equal(field(setting()).visible, true);
  assert.match(field(setting()).children[0].binding.field.tooltip, /одного насоса/);
  assert(setting().issues.some(i => i.key === "pumpCableLengthM"));
  ctx.settings.values.pumpCableLengthM = 15.5;
  const p = calculation(), items = p.entities["station-spec"].items;
  assert.equal(p.entities["station-settings"].pumpCableLengthM, 15.5);
  assert.equal(items.find(i => i.name === "Кабель ВВГЭнг(А)-LS 4×1,5").quantity, 31);
  const relays = items.filter(i => i.assemblyRole === "pressure-switch").reduce((n, i) => n + i.quantity, 0);
  const sensors = items.filter(i => i.option === "pressureTransducer").reduce((n, i) => n + i.quantity, 0);
  assert(relays > 0 && sensors > 0);
  assert.equal(items.find(i => i.name === "Кабель МКЭШнг(А)-LS 2×0,5").quantity, (sensors + relays) * 2);
  assert.equal(items.find(i => i.name === "Гофра DN20").quantity, 31 + (sensors + relays) * 2);
  ctx.settings.values.cabinetSeparate = false;
  assert.equal(field(setting()).visible, false);
  assert.equal(calculation().entities["station-spec"].items.find(i => i.name === "Кабель ВВГнг(А)-LS 4×1,5").quantity, 4);
});

test("the complete station graph accepts deeply frozen shared catalogue snapshots without mutation",()=>{
  const {program,dn,collectors,spec}=chain(),ctx=selectedContexts(program),resource=structuredClone(stationCatalog);
  const freeze=value=>{if(value&&typeof value==="object"&&!Object.isFrozen(value)){Object.freeze(value);for(const child of Object.values(value))freeze(child);}return value;};
  freeze(resource);const before=JSON.stringify(resource);
  for(const context of Object.values(ctx))context.resources.station_catalog=resource;
  for(const id of [dn.id,collectors.id,spec.id]){
    const result=evaluateProduct(program,id,ctx);
    assert(result.value?.project);assert(!result.issues.some(issue=>/read only|readonly|extensible|frozen|Cannot assign|Cannot add property|Cannot delete property/i.test(issue.message)));
  }
  const result=evaluateProduct(program,spec.id,ctx);
  assert(result.value.project.entities["station-spec"].items.some(item=>item.option==="primaryPump"&&item.quantity===2));
  assert.equal(JSON.stringify(resource),before);assert(Object.isFrozen(resource.components.items));
});

test("collector template retains a stale database record for refreshing in UI while excluding it from specification",async()=>{
  const {program,collectors,spec}=chain(),ctx=selectedContexts(program);
  // New catalogue executions require an explicit spacing decision when the pinned legacy version has no rule.
  const { collectorSpacingConfirmation }=await loadTs(new URL("collector-spacing.ts",base));
  const preliminary=evaluateProduct(program,collectors.id,ctx).trace[collectors.id+"/resolve"].outputs.resolved;
  const manual=structuredClone(preliminary.entity);
  for(const side of ["suction","discharge"]){manual[side].spacing1=500;manual[side].spacing1Manual=true;}
  ctx[collectors.id].values={collectorState:manual};
  const pending=evaluateProduct(program,collectors.id,ctx).trace[collectors.id+"/resolve"].outputs.resolved;
  for(const side of ["suction","discharge"])manual[side].spacing1Confirmation=collectorSpacingConfirmation(pending.entity[side].configuration,0);
  ctx[collectors.id].values={collectorState:manual};
  const initial=evaluateProduct(program,collectors.id,ctx),resolved=initial.trace[collectors.id+"/resolve"].outputs.resolved;
  const state=structuredClone(resolved.entity),card=state.suction,calculation=structuredClone(initial.trace[collectors.id+"/calculate"].outputs.calculations.suction);
  assert(card.code);assert(calculation);
  // A formerly complete saved assembly belongs to an older catalogue revision.
  calculation.catalogVersion="older-catalogue";calculation.complete=true;calculation.price=12345;
  card.calculation=calculation;card.calculationSourceFingerprint=card.sourceFingerprint;card.databaseStatus="found";
  card.database={id:"older-saved-collector",code:card.code,configuration:card.configuration,calculation,price:12345,priceUpdatedAt:"2026-01-01T00:00:00Z",source:"TEST FIXTURE ONLY"};
  ctx[collectors.id].values={collectorState:state};
  const current=evaluateProduct(program,collectors.id,ctx),panel=findView(current.view,"collector-constructor");
  assert.equal(panel.collector.result.entity.suction.databaseStatus,"found");
  assert.equal(panel.collector.result.entity.suction.database.id,"older-saved-collector");
  assert.equal(panel.collector.result.entity.suction.status,"stale");
  assert.equal(current.value.entity.suction.database,null);
  const specification=evaluateProduct(program,spec.id,ctx),row=specification.value.project.entities["station-spec"].items.find(item=>item.option==="suctionCollector");
  assert(row);assert.notEqual(row.status,"selected");assert.notEqual(row.technicalStatus,"ready");
});

test("manual DN settings propagate into collector recommendation while stale pump proof never remains selected",()=>{
  const {program,dn,collectors,spec}=chain(),ctx=selectedContexts(program);
  ctx[dn.id].values={dnOverrides:{...defaultDnOverrides(),suctionCollectorDn:125,dischargeCollectorDn:150,suctionValveDn:65,dischargeValveDn:80,connectionType:"flanged",pn:25,collectorMaterial:"st20"}};
  const c=evaluateProduct(program,collectors.id,ctx);assert.equal(c.value.entity.suction.recommended.dn,125);assert.equal(c.value.entity.discharge.recommended.dn,150);assert.equal(c.value.entity.suction.recommended.primary.dn,65);assert.equal(c.value.entity.discharge.recommended.primary.dn,80);assert.equal(c.value.entity.suction.recommended.pn,25);assert.equal(c.value.entity.suction.recommended.material,"st20");
  ctx.settings.values={...settings,"main.head":21};
  const stale=evaluateProduct(program,dn.id,ctx);assert.equal(stale.value.pumps.length,0);assert.equal(stale.value.project.station.selectedPumpId,undefined);assert(stale.issues.some(issue=>/подтверд|выбран|выбор/i.test(issue.message)));
  const next=evaluateProduct(program,spec.id,ctx);assert(!next.value?.project?.entities["station-spec"]?.items.some(item=>item.option==="primaryPump"&&item.status==="selected"));
});

test("questionnaire duty changes propagate to both collectors while the circuit valves keep their own sizes", () => {
  const { program, dn, collectors } = chain(), ctx = contexts(program);
  ctx.settings.values = { ...settings, stationType: "combined", "main.flowRate": 50, "main.workingPumpCount": 2,
    "secondary.flowRate": 80, "secondary.head": 20, "secondary.workingPumpCount": 4, "secondary.reservePumpCount": 2 };
  for (const [simultaneous, flow, size] of [[false,80,125], [true,130,200], [false,80,125]]) {
    ctx.settings.values.combinedCircuitsSimultaneous = simultaneous;
    const data = evaluateProduct(program, dn.id, ctx).value;
    const cards = evaluateProduct(program, collectors.id, ctx).value.entity;
    assert.equal(data.collectors.flow, flow);
    for (const side of ["suction", "discharge"]) {
      const field = side + "CollectorDn", card = cards[side];
      assert.equal(data.collectors[field], size);
      assert.equal(data.project.entities["station-dn"][field], null, "automatic DN remains automatic in the project settings");
      assert.equal(card.recommended.dn, size);
      assert.equal(card.configuration.dn, size);
      assert.equal(card.configuration.primary.dn, 80);
      assert.equal(card.configuration.secondary.dn, 65);
    }
  }
  ctx[dn.id].values = {dnOverrides: { suctionCollectorDn: 150, dischargeCollectorDn: 250 }};
  ctx.settings.values.combinedCircuitsSimultaneous = true;
  const fixed = evaluateProduct(program, collectors.id, ctx).value.entity;
  assert.equal(fixed.suction.recommended.dn, 150);
  assert.equal(fixed.discharge.recommended.dn, 250);
  ctx[dn.id].values = {dnOverrides: evaluateProduct(program, dn.id, ctx).value.resetOverrides};
  assert.equal(evaluateProduct(program, collectors.id, ctx).value.entity.suction.recommended.dn, 200);
});

test("base role cannot mutate DN through an actual binding or a forged editable binding",()=>{
  const {program,dn}=chain(),ctx=selectedContexts(program,"base"),result=evaluateProduct(program,dn.id,ctx),binding=result.bindings.find(b=>b.toolId===dn.id&&b.key==="dnOverrides");
  assert(binding);assert.equal(binding.permission,"all");assert.equal(binding.editable,false);
  const current=Object.fromEntries(program.tools.map(t=>[t.id,ctx[t.id].values])),value={...defaultDnOverrides(),pn:25};
  assert.throws(()=>applyParameterWrites(current,result.bindings,[{binding,value}],dn.id),/недоступно/);
  assert.throws(()=>applyParameterWrites(current,result.bindings,[{binding:{...binding,editable:true},value}],dn.id),/Привязка/);
  assert.equal(current[dn.id].dnOverrides,undefined);
});

test("specification options write the exact upstream DN parameter and update collector inputs",()=>{
  const {program,dn,collectors,spec}=chain(),ctx=selectedContexts(program),evaluation=evaluateProduct(program,spec.id,ctx),view=findView(evaluation.view,"specification");
  assert.equal(view.specificationBindings.hydraulic.toolId,dn.id);assert.equal(view.specificationBindings.hydraulic.key,"hydraulicOptions");assert.equal(view.specificationBindings.dn.toolId,dn.id);assert.equal(view.specificationBindings.dn.key,"dnOverrides");
  const current=Object.fromEntries(program.tools.map(t=>[t.id,ctx[t.id].values]));
  const options={products:{"suction:plug":"explicit-choice"},hoseLengthMm:800};
  const updated=applyParameterWrites(current,evaluation.bindings,[{binding:view.specificationBindings.hydraulic,value:options}],spec.id);
  assert.deepEqual(updated[dn.id].hydraulicOptions,options);assert.equal(updated[spec.id].hydraulicOptions,undefined);
  for(const tool of program.tools)ctx[tool.id].values=updated[tool.id];
  const collector=evaluateProduct(program,collectors.id,ctx),specification=evaluateProduct(program,spec.id,ctx);
  assert.deepEqual(collector.value.project.entities["station-settings"].hydraulicOptions,options);
  assert.deepEqual(specification.value.project.entities["station-settings"].hydraulicOptions,options);
});

test("the station algorithm upgrade compiles automatic insertions and removes the specification DN editor binding", async () => {
  const { enableAutomaticStationInsertions } = await loadTs(new URL("node-tools/specification-upgrade.ts", base));
  const { dn, collectors, spec, program: priorProgram } = chain();
  const original = structuredClone(spec.document);
  const upgraded = enableAutomaticStationInsertions(spec.document);
  assert.deepEqual(spec.document, original);
  assert.deepEqual(enableAutomaticStationInsertions(upgraded), upgraded);

  for (const id of [dn.diagram, collectors.diagram]) {
    assert.deepEqual(upgraded.diagrams.find(graph => graph.id === id), original.diagrams.find(graph => graph.id === id));
  }
  const specification = upgraded.diagrams.find(graph => graph.id === spec.diagram);
  assert.equal(specification.nodes.find(node => node.id === "lines").type, "spec.linesAutomatic");
  assert(!specification.edges.some(edge => edge.to === "panel" && edge.input === "dnBinding"));

  const program = compileTools(upgraded, "station-automatic-insertions"), context = selectedContexts(program);
  const view = findView(evaluateProduct(program, spec.id, context).view, "specification");
  assert.equal(view.specificationBindings.dn, undefined);
  assert.equal(view.specificationBindings.hydraulic.toolId, dn.id);
  assert.equal(view.specificationBindings.manual.toolId, spec.id);
  assert.equal(findView(evaluateProduct(program, dn.id, context).view, "dn-calculator").binding.key, "dnOverrides");
  const prior = findView(evaluateProduct(priorProgram, spec.id, selectedContexts(priorProgram)).view, "specification");
  assert.equal(prior.specificationBindings.dn.key, "dnOverrides");
});

test("server rejects forged saved DN overrides for base role",async()=>{
  const {engineeringStore}=await import("./fixtures/engineering-store.mjs");
  const store=await engineeringStore({catalogService:{fetch:async()=>Response.json(snapshot)}});
  try{
    const storage=await store.load("node-tools/storage-server"),state=await storage.toolState(),defaults=await storage.toolDefaults();
    const doc=addPumpProductFixture(prepareDocument(state.draft));
    const added=addStationTool(doc,"dn",{settingsId:"settings",selectionId:"pumpFixture"});
    // This isolated permission test uses a constant explicit base input; catalogue
    // persistence and the complete station chain are covered independently.
    const graph=added.document.diagrams.find(g=>g.id===added.diagram);
    graph.nodes=graph.nodes.filter(n=>n.id!=="catalog");graph.edges=graph.edges.filter(e=>e.from!=="catalog"&&e.to!=="catalog");graph.nodes.find(n=>n.id==="context").values.baseSettings=baseSettings;
    const published=await storage.toolCommand({action:"publish",revision:state.revision,document:added.document,contexts:{settings,pumpFixture:{},[added.id]:{}}},"Тест DN");
    const program=await storage.toolProgram(published.active),sources=await storage.toolResources(program),productState=await store.load("node-tools/product-state");
    const previous={schema:1,tools:{settings:{version:"node-tools-v1",values:settings,baseVersions:defaults.baseVersions}}};
    const data=productState.migrateProduct(program,previous,defaults.defaults,defaults.baseVersions,"admin",sources.resources,sources.sourceVersions).data;
    await storage.verifyWorkspace(data,previous,"admin");
    const forged=structuredClone(data);forged.tools[added.id].values.dnOverrides={...defaultDnOverrides(),pn:25};
    await assert.rejects(()=>storage.verifyWorkspace(forged,data,"base"),error=>error.status===403&&/Редактирование параметра недоступно/.test(error.message));
  }finally{store.close();}
});


test("hidden frame Instrument evaluates in the specification dependency chain without a product cycle", async () => {
  const { addFrameCalculation } = await loadTs(new URL("node-tools/frame-upgrade.ts",base));
  const {spec} = chain(), before = JSON.stringify(spec.document);
  const added = addFrameCalculation(spec.document,spec.id);
  assert.equal(JSON.stringify(spec.document),before);
  assert.equal(addFrameCalculation(added.document,spec.id).id,added.id);
  const program = compileTools(added.document,"hidden-frame-v1");
  const hidden = program.tools.find(t=>t.id===added.id);
  assert.equal(hidden.name,"Расчёт рамы");
  assert.equal(hidden.enabled,true); assert.equal(hidden.workspaceVisible,false);
  const result = evaluateProduct(program,spec.id,selectedContexts(program));
  assert(result.value?.project, JSON.stringify(result.issues));
  assert.equal(result.value.project.entities["station-spec"].frameCalculation.status,"incomplete");
  assert(Object.keys(result.trace).some(k=>k.startsWith(added.id+"/")&&k.endsWith("stage7")));
  assert(result.value.project.entities["station-spec"].items.some(i=>i.option==="primaryPump"));
});


test("archived frame titles are normalized in product copies while custom names and calculation data are preserved", async () => {
  const { addFrameCalculation } = await loadTs(new URL("node-tools/frame-upgrade.ts", base));
  const { renameFrameDocument, renameFrameProgram } = await loadTs(new URL("node-tools/frame-title.ts", base));
  const { spec } = chain();
  const frame = addFrameCalculation(spec.document, spec.id);
  const root = frame.document.diagrams.find(graph => graph.id === frame.document.product.root);
  const instance = root.nodes.find(node => node.id === frame.id);
  const copyId = "frameCopy";
  root.nodes.push({ ...structuredClone(instance), id: copyId, name: "Рама резервной линии" });
  root.edges.push(...root.edges.filter(edge => edge.to === frame.id).map(edge => ({ ...edge, to: copyId })));

  // The specification itself contains frame stages through the real product wires.
  // Giving it a historical frame title must not make it a frame instrument.
  const previousTitle = "Расчёт гнутой рамы";
  root.nodes.find(node => node.id === spec.id).name = previousTitle;
  frame.document.diagrams.find(graph => graph.id === spec.diagram).nodes.find(node => node.id === "form").values.title = previousTitle;
  frame.document.tools.push({ id: frame.id, name: previousTitle, diagram: frame.diagram, category: "Обработка и отображение", tests: [] });
  const setFrameTitles = (doc, title) => {
    doc.diagrams.find(graph => graph.id === doc.product.root).nodes.find(node => node.id === frame.id).name = title;
    doc.tools.find(tool => tool.id === frame.id).name = title;
    const definition = doc.types.find(type => type.id === instance.type);
    definition.name = title;
    definition.description = title;
    const graph = doc.diagrams.find(graph => graph.id === frame.diagram);
    graph.name = title;
    graph.nodes.find(node => node.id === "form").values.title = title;
  };
  const parsedCopy = value => JSON.parse(JSON.stringify(value));
  const version = "archived-frame-version";
  const copiedAlgorithm = "copied-station-algorithm";
  for (const [savedTitle, expectedTitle] of [
    [previousTitle, "Расчёт рамы"],
    ["Подбор и расчёт рамы", "Расчёт рамы"],
    ["Расчёт гнутой рамы для цеха", "Расчёт гнутой рамы для цеха"],
  ]) {
    const document = parsedCopy(frame.document);
    setFrameTitles(document, savedTitle);
    const expected = parsedCopy(document);
    setFrameTitles(expected, expectedTitle);
    const program = parsedCopy({ ...compileTools(document, version), algorithmId: copiedAlgorithm });
    const expectedProgram = parsedCopy({ ...compileTools(expected, version), algorithmId: copiedAlgorithm });

    renameFrameDocument(document);
    renameFrameProgram(program);
    assert.deepEqual(document, expected);
    assert.deepEqual(program, expectedProgram);

    const result = evaluateProduct(program, spec.id, selectedContexts(program));
    assert.equal(result.value.project.entities["station-spec"].frameCalculation.status, "incomplete");
    assert.ok(result.trace[frame.id + "/stage7"]);
    renameFrameDocument(document);
    renameFrameProgram(program);
    assert.deepEqual(document, expected);
    assert.deepEqual(program, expectedProgram);
  }
});

test("SMART cabinet template feeds the specification through explicit wires and retains pinned source data", () => {
  const {spec,dn} = chain(), before = JSON.stringify(spec.document);
  const added = addStationTool(spec.document,"cabinet",{dnId:dn.id});
  assert.equal(JSON.stringify(spec.document),before);
  const program = compileTools(added.document,"smart-cabinet-v1"), ctx = contexts(program);
  ctx.settings.values = {...ctx.settings.values,stationType:"smart"};
  const selection = evaluateProduct(program,"pumpFixture",ctx).trace["pumpFixture/checkSelection"].outputs.selection;
  ctx.pumpFixture.values = {selectedPump:{variantId:pump.id,snapshotId:selection.snapshotId,requestKey:selection.requestKey}};
  const result = evaluateProduct(program,added.id,ctx);
  assert.equal(result.value.status,"ready");
  assert.equal(result.value.pumpCount,2);
  assert.equal(result.value.cabinet.pumpCount,2);
  assert.equal(result.value.pumpPower,3);
  assert(findView(result.view,"cabinet-configurator"));
  assert(program.product.dependencies[spec.id].includes(added.id));
  const s = evaluateProduct(program,spec.id,ctx), row = s.value.project.entities["station-spec"].items.find(r=>r.option==="controlCabinet");
  assert.equal(row.equipmentId,result.value.cabinet.id);
  assert.equal(row.price,result.value.price);
  assert.equal(s.issues.filter(i=>i.severity==="error").length,0);
  assert.equal(result.issues.filter(i=>i.severity==="error").length,0);
  const root = added.document.diagrams.find(g=>g.id===added.document.product.root);
  const edge = root.edges.find(e=>e.from===added.id&&e.to===spec.id);
  assert(edge);
  const {connectCabinetTools} = cabinetConnections;
  const saved=JSON.stringify(added.document);connectCabinetTools(added.document);assert.equal(JSON.stringify(added.document),saved);
  // A broken explicit connection cannot silently fall back to a hidden selection.
  root.edges=root.edges.filter(e=>e!==edge);
  const broken=compileTools(added.document,"smart-cabinet-disconnected"), noCabinet=evaluateProduct(broken,spec.id,ctx);
  assert.equal(noCabinet.value.project.entities["station-spec"].items.find(r=>r.option==="controlCabinet").price,null);
  assert(noCabinet.value.issues.some(i=>i.key==="configured"));
  ctx.settings.values={...ctx.settings.values,"main.reservePumpCount":2};
  assert.equal(evaluateProduct(program,added.id,ctx).value.cabinet.pumpCount,3);
  ctx.settings.values={...ctx.settings.values,"main.flowRate":11};
  assert.equal(evaluateProduct(program,added.id,ctx).value.cabinet,null,"stale pump confirmation cannot select a cabinet");
});
