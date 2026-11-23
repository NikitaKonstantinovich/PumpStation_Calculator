import test from 'node:test';
import assert from 'node:assert/strict';
import {load,fixture,choose,sync,role,resources,rows,assessSpecification} from './fixtures/station-specification.mjs';
const {nodeSpecificationPresentation}=await load('node-tools/specification-notices');
function project(){
 const pump=resources.pumps.find(p=>p.power===4);assert(pump);
 const p=sync(choose(fixture(),pump.id,3,1));
 const cabinet=role(p,'controlCabinet');
 assert.equal(cabinet.equipmentId,'BP-4-5,5');assert.equal(cabinet.technicalStatus,'unverified');
 assert.match(cabinet.description,/выбран ближайший больший номинал 5,5/);
 return p;
}

test('nearest larger cabinet rating stays visible without affecting readiness or totals',()=>{
 const p=project(),cabinet=role(p,'controlCabinet'),before=JSON.stringify(p);
 const presentation=nodeSpecificationPresentation(cabinet);
 assert.equal(presentation.hasWarning,true);assert.equal(presentation.severity,'warning');
 assert.match(presentation.warningText,/точного ШУ.*4.*ближайший больший номинал 5,5/);
 const reference=structuredClone(p),confirmed=role(reference,'controlCabinet');
 confirmed.status='selected';confirmed.technicalStatus='ready';
 assert.deepEqual(assessSpecification(p),assessSpecification(reference));
 assert.equal(JSON.stringify(p),before);
});

test('missing price, unresolved cabinet selection and explicit technical errors still block readiness',()=>{
 for(const patch of [
  {price:null}, {equipmentId:undefined}, {technicalStatus:'error'}, {technicalStatus:'stale'},
  {technicalStatus:'incomplete'}, {technicalNotes:['Шкаф FPJ: проверьте мощность жокей-насоса.']},
  {description:'Шкаф управления не найден в базе'},
 ]){
  const p=project(),cabinet=role(p,'controlCabinet');Object.assign(cabinet,patch);
  const index=rows(p).indexOf(cabinet),readiness=assessSpecification(p);
  assert(readiness.findings.some(f=>f.id===`spec/readiness/${'price' in patch?'price':'item'}/${index}`),JSON.stringify(patch));
  assert.equal(readiness.ready,false);
 }
 const p=project(),cabinet=role(p,'controlCabinet');cabinet.quantity=0;
 assert(assessSpecification(p).findings.some(f=>f.id==='spec/readiness/controlCabinet/quantity'));
});
