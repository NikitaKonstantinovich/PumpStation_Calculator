// Exact execution bindings; source dimensions and owner-approved clamp assumption
// are deliberately recorded separately. Existing STEP grids are preserved.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {readCatalogSnapshot} from '../services/local-storage/node-catalog.mjs';
const root=new URL('../',import.meta.url),json=async p=>JSON.parse(await readFile(new URL(p,root),'utf8'));
const catalog=readCatalogSnapshot(process.argv[2]??'E:/PumpStation_Calculator/database/catalog-v2/pumps.sqlite');
const identities=(await json('data/pump-mountings-reviewed.json')).rows;
const dwg=await json('data/onis-mbl-dwg-mounts.json');
const spatial=await json('data/pump-catalog/onis-spatial-data.json');
const assumption='По указанию пользователя 18.11.2026 толщина лапы и высота зажима приняты 12 мм для расчёта; это допущение, а не заводской размер.';
const clearance='М12 выбран для отверстия Ø14 мм (диаметральный зазор 2 мм); длина сквозного болта рассчитывается по пакету лапа + полка швеллера + две шайбы + гайка + запас резьбы 5 мм. Прочность соединения отдельно не подтверждается.';
const sources={pdf:'data/sources/onis-mbl/catalog-mbl.pdf',workbook:'data/sources/onis-mbl2026/MBL.xlsx',small:'data/sources/onis-mbl2026/small-pump.png',large:'data/sources/onis-mbl2026/large-pump.png'};
const evidence=Object.fromEntries(await Promise.all(Object.entries(sources).map(async([k,path])=>[k,{path,sha256:createHash('sha256').update(await readFile(new URL(path,root))).digest('hex')}])));
const rows=[];
for(const item of catalog.items.filter(i=>i.pump.manufacturer==='ONIS'&&['MBL','MBL (2026)'].includes(i.pump.series))){
 const p=item.pump,identity=identities.find(r=>r.variantId===p.id);assert(identity&&identity.designation===p.execution&&identity.article===p.article);
 const old=dwg.rows.find(r=>r.variantId===p.id);
 let mounting,proof,layout,dimensions,flowOffsetMm,bodyBounds;
 if(old){
  mounting=structuredClone(old.mounting);proof=structuredClone(old.evidence);layout='dwg';
  const c=mounting.cad,b=c.boundsMm;flowOffsetMm=c.anchorMm[0];bodyBounds={minX:b[1],maxX:b[4],minY:b[0]-flowOffsetMm,maxY:b[3]-flowOffsetMm};
 }else{
  const modern=p.series==='MBL (2026)';
  const workbook=modern?Object.values(spatial.pumps).find(v=>v.model===p.model&&v.series===p.series):null;
  if(modern)assert(workbook?.source==='mbl2026-user-workbook-20261031');
  dimensions=modern?workbook.dimensions:Object.fromEntries(p.dimensions.sourceValues.map(v=>[v.symbol,v.valueMm]));
  const d=dimensions,large=modern&&workbook.drawingLayout==='large';layout=large?'2026-large':modern?'2026-small':'catalogue';
  if(!modern)assert.equal(d.S,14);
  for(const key of ['A','B','D','E','F','H1','H2',...(large?['H','K','M','W','X','Y']:[])])assert(Number.isFinite(d[key])&&d[key]>0,p.model+'/'+key);
  const width=large?Math.max(d.F,d.K,d.Y):d.F;
  flowOffsetMm=d.D/2;bodyBounds={minX:-width/2,maxX:width/2,minY:-flowOffsetMm,maxY:flowOffsetMm};
  const source=modern?`MBL.xlsx · ${workbook.workbookSheet}!A${workbook.workbookRow}; ${large?'большая':'малая'} схема пользователя`:`Каталог ONIS MBL, стр. 13 (PDF 15); ${p.dimensions.dimensionSetId}`;
  const holes=[];
  // Inlet plane is X=0; A locates the pump-foot midpoint.
  for(const x of [-d.E/2,d.E/2])for(const y of [d.A-d.B/2,d.A+d.B/2])holes.push({x,y:y-flowOffsetMm,diameterMm:14});
  // On the large drawing W runs from the rear pump hole to the front motor hole;
  // M is the longitudinal motor pitch and X the transverse motor pitch.
  if(large)for(const x of [-d.X/2,d.X/2])for(const y of [d.A+d.B/2+d.W,d.A+d.B/2+d.W+d.M])holes.push({x,y:y-flowOffsetMm,diameterMm:14});
  assert(holes.every(h=>h.x>=bodyBounds.minX&&h.x<=bodyBounds.maxX&&h.y>=bodyBounds.minY&&h.y<=bodyBounds.maxY),p.model+' holes outside envelope');
  proof={kind:'catalogue_monobloc_mount',...(modern?evidence.workbook:evidence.pdf),scope:'catalogue_layout',...(modern?{drawing:evidence[large?'large':'small'],sheet:workbook.workbookSheet,row:workbook.workbookRow}:{page:15}),dimensions:structuredClone(d),validation:large?'8 отверстий: насос A±B/2, ±E/2; двигатель A+B/2+W и +M, ±X/2. S=4×14 на каждой группе лап.':'4 отверстия: A±B/2, ±E/2. Диаметр 14 мм. Задняя стойка без обозначения сверловки не добавляет крепёж.'};
  mounting={verified:true,scope:'catalogue_layout',source:`${p.model}: ${source}`,bounds:bodyBounds,holes};
 }
 mounting.footThicknessMm=12;mounting.clampHeightMm=12;mounting.boltDiameterMm=12;
 mounting.fastenerSource=assumption+' '+clearance;
 mounting.note=(old?'Сохранена сетка четырёх отверстий восстановленной STEP-модели. ':'Монтажная сетка по размерной схеме соответствующего исполнения. ')+assumption;
 rows.push({...Object.fromEntries(['variantId','modelId','manufacturer','series','designation','article','motor'].map(k=>[k,identity[k]])),layout,evidence:proof,status:'dimensions_ready',missing:[],assumptions:[assumption],mounting,
  channel:{axisX:0,flowOffsetMm,bodyBounds},fasteners:{boltDiameterMm:12,clampHeightMm:12,footThicknessMm:12,holeDiameterMm:14,holeCount:mounting.holes.length,basis:'owner_approved_assumption',source:mounting.fastenerSource}});
}
assert.equal(rows.filter(r=>r.series==='MBL').length,44);assert.equal(rows.filter(r=>r.series==='MBL (2026)').length,99);assert.equal(rows.filter(r=>r.layout==='dwg').length,37);
const result={schema:1,version:'onis-mbl-mounting-fasteners-2026-11-18-v1',decision:{date:'2026-11-18',clampHeightMm:12,basis:'explicit_owner_instruction',note:assumption},sources:evidence,rows};
await writeFile(new URL('data/onis-mbl-fasteners-reviewed.json',root),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({models:rows.length,layouts:Object.fromEntries([...new Set(rows.map(r=>r.layout))].map(k=>[k,rows.filter(r=>r.layout===k).length])),holes:rows.reduce((s,r)=>s+r.mounting.holes.length,0)}));
