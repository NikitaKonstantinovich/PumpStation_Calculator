import test from 'node:test';
import assert from 'node:assert/strict';
import {load,json,resources} from './fixtures/station-specification.mjs';
const {withFramePrices}=await load('frame-calculation/catalog-prices');
const {frameSupportCandidates,supportFasteners}=await load('frame-calculation/supports');
const {componentPrice,componentField,bindFramePart}=await load('frame-calculation/components');
const {cabinetProfile}=await load('frame-calculation/hardware');
const {withComponentMasses}=await load('component-mass-catalog');
const frames=(await json('data/frame-catalog-import.json')).items;
const fresh=withComponentMasses(withFramePrices([...resources.components.items,...frames]));

test('cabinet profile cuts share the per-piece tariff and bind only to their own length',async()=>{
 const stock=(await json('data/frame-fasteners-import.json')).items.filter(i=>i.id.startsWith('frame-hardware-profile-'));
 for(const length of [600,800,850,950]){
  const part=bindFramePart(cabinetProfile(length),stock);
  assert.equal(part.unitPriceRub,399.33);assert.equal(part.lengthMm,length);
  assert.equal(part.componentId,[600,800].includes(length)?`frame-hardware-profile-${length}`:undefined);
  assert.match(part.source,/Доп оборудование!G21/);
 }
 const cut=cabinetProfile(850);
 const reference=stock.find(i=>i.id==='frame-hardware-profile-800');
 const perPiece=amount=>[{label:'Цена, руб./шт.',currency:'RUB',amount}];
 const perMetre=[{label:'Цена, руб./м',currency:'RUB',amount:1000}];
 const quoted={...reference,prices:perPiece(450),fields:[...reference.fields,{column:'Масса, кг',headerPath:['Масса, кг'],value:2}]};
 for(const items of [[],[{...reference,prices:perMetre}]]){
  assert.equal(bindFramePart(cut,items).unitPriceRub,399.33);
 }
 const otherLength=bindFramePart(cut,[quoted]);
 assert.equal(otherLength.unitPriceRub,450);assert.equal(otherLength.unitMassKg,null);
 assert.equal(otherLength.componentId,undefined);
 assert.match(otherLength.source,/frame-hardware-profile-800/);assert.doesNotMatch(otherLength.source,/399,33/);
 const exact={id:'project-profile-850',catalogId:'метизы',family:cut.name,fields:[{column:'Масса, кг',headerPath:['Масса, кг'],value:1.7}]};
 for(const [prices,expected] of [[[],450],[perMetre,450],[perPiece(0),0],[perPiece(510),510]]){
  const part=bindFramePart(cut,[quoted,{...exact,prices}]);
  assert.equal(part.componentId,exact.id);assert.equal(part.unitPriceRub,expected);assert.equal(part.unitMassKg,1.7);
 }
});

test('price completion preserves existing prices, support passports and source input',()=>{
 const original=frames.find(i=>i.id==='frame-support-6'),copy=structuredClone(original);
 const enriched=withFramePrices([original],false)[0];
 assert.deepEqual(original,copy);assert.equal(componentPrice(enriched),1091);
 assert.deepEqual(componentField(enriched,'FRAME_SUPPORT'),componentField(original,'FRAME_SUPPORT'));
 assert.deepEqual(componentField(enriched,'FRAME_CAD'),componentField(original,'FRAME_CAD'));
 for(const amount of [0,555]){const priced={...original,prices:[{amount,label:'Цена, руб./шт.',currency:'RUB'}]};assert.deepEqual(withFramePrices([priced],false),[priced]);}
 const other={...original,family:'another support'};assert.deepEqual(withFramePrices([other],false),[other]);
 assert.deepEqual(withFramePrices(fresh),fresh);
 assert.match(componentField(enriched,'Источник цены'),/Ориентировочная.*37 мм вместо 27,5/);
});

test('all automatically selectable supports have sourced unit prices and unchanged capacity',()=>{
 const before=frameSupportCandidates(frames).filter(s=>s.verified),after=frameSupportCandidates(fresh).filter(s=>s.verified);
 assert.deepEqual(after.map(s=>[s.id,s.capacityKg,s.massKg]),before.map(s=>[s.id,s.capacityKg,s.massKg]));
 assert(after.every(s=>s.priceRub>0&&s.source.includes('17.11.2026')));
 assert.deepEqual(after.map(s=>s.priceRub),[2393,724,1091]);
});

test('both sides of each support bind one priced DIN127 B without changing its estimated mass',()=>{
 for(const d of [8,10,16]){
  const old=supportFasteners(d,16,resources.components.items).find(p=>p.id==='frame/support-spring');
  const spring=supportFasteners(d,16,fresh).find(p=>p.id==='frame/support-spring');
  assert.equal(spring.componentId,`frame-hardware-spring-m${d}-din127b`);assert.equal(spring.quantity,16);
  assert.equal(spring.unitMassKg,old.unitMassKg);assert.equal(spring.unitPriceRub,d===16?8:3);
  assert.match(spring.source,/Крепком/);
 }
});

test('the screenshot missing lines receive RUB per-piece prices and correct totals',()=>{
 const bolt=fresh.find(i=>i.id==='frame-standard-bolt-m8-40');
 const support=frameSupportCandidates(fresh).find(s=>s.id==='frame-support-6');
 const spring=supportFasteners(10,16,fresh).find(p=>p.id==='frame/support-spring');
 assert.equal(componentPrice(bolt),6.8);assert.equal(componentPrice(fresh.find(i=>i.id==='frame-standard-bolt-m10-40')),11.3);
 assert.equal(4*componentPrice(bolt)+8*support.priceRub+16*spring.unitPriceRub,8803.2);
});
