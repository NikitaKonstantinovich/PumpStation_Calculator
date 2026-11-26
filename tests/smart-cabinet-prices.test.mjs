import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadTs} from './load-ts.mjs';

const read = async file => JSON.parse(await readFile(new URL('../' + file, import.meta.url)));
const load = file => loadTs(new URL('../app/frame-calculation/' + file + '.ts', import.meta.url));
const {sameSmartFastener, withSmartFastenerPrices} = await load('smart-cabinet-prices');
const {componentPrice, componentField} = await load('components');
const smart = await read('data/smart-cabinet-fasteners.json');
const imported = (await read('data/frame-fasteners-import.json')).items;
const bralo = (await read('public/binding-components.json')).items.find(i => i.id === 'метизы-004-r0120');
const shortRivet = smart.find(i => i.id.endsWith('23301060030'));
const longRivet = imported.find(i => i.id.endsWith('23301060055'));
const bolt = smart.find(i => i.id === 'smart-cabinet-bolt-m6-35');
const rub = amount => [{label:'Цена, руб./шт.', currency:'RUB', amount}];

test('retail piece prices apply to every documented M6 fastener of either cabinet joint', () => {
  const catalogue = [...smart, ...imported];
  const original = structuredClone(catalogue);
  const priced = withSmartFastenerPrices(catalogue);
  const expected = {'smart-cabinet-bolt-m6-20':2.26, 'frame-hardware-bolt-m6-25':2.23,
    'frame-hardware-bolt-m6-30':2.32, 'smart-cabinet-bolt-m6-35':2.54, 'smart-cabinet-washer-m6':0.27,
    'smart-cabinet-washer-m6-wide':0.55, 'smart-cabinet-nut-m6':0.38};
  for (const [id, value] of Object.entries(expected)) {
    const item = priced.find(i => i.id === id);
    assert.equal(componentPrice(item), value, id);
    const source = componentField(item, 'FRAME_PRICE_SOURCE');
    assert.equal(source.unit, 'шт.');
    assert.equal(source.amount, value);
    assert.equal(source.checked, '2026-11-25');
    assert.match(source.url, /^https:\/\/etr24\.ru\/catalog\//);
    assert.ok(componentField(item, 'Источник цены').includes(source.article));
  }
  assert.deepEqual(catalogue, original);
  assert.deepEqual(withSmartFastenerPrices(priced), priced);
});

test('pinned prices retain their units and source, including explicit zero and a new row id', () => {
  for (const price of [0, 17.23]) {
    const pinned = {...bolt,id:'project-supplier',prices:rub(price)};
    assert.equal(sameSmartFastener(bolt, pinned), true);
    assert.equal(withSmartFastenerPrices([pinned])[0], pinned);
  }
  const bulk = {...bolt,prices:[{label:'Цена за партию / 100 шт.',currency:'RUB',amount:345}]};
  assert.equal(withSmartFastenerPrices([bulk])[0], bulk);
  assert.equal(componentPrice(bulk), 3.45);
  const foreign = {...bolt,prices:[{label:'Цена / шт.',currency:'EUR',amount:1}]};
  const [item] = withSmartFastenerPrices([foreign]);
  assert.equal(componentPrice(item), 2.54);
  assert.deepEqual(item.prices.at(-1), foreign.prices[0]);
});

test('a quote cannot price a different length, strength, finish or washer diameter', () => {
  const change = (item, column, value) => ({...item,id:'other',fields:item.fields.map(f=>f.column === column ? {...f,value} : f)});
  const wide = smart.find(i=>i.id === 'smart-cabinet-washer-m6-wide');
  for (const [reference, other] of [[bolt,change(bolt,'Длина болта, мм',36)],
    [bolt,change(bolt,'Наименование',bolt.family.replace('8.8','5.8'))],
    [bolt,change(bolt,'Наименование',bolt.family.replace(' Ц ',' A2 '))],
    [wide,change(wide,'Наружный диаметр, мм',12)], [bolt,{...bolt,id:'other',catalogId:'construction'}]]) {
    assert.equal(sameSmartFastener(reference, other), false);
    assert.equal(withSmartFastenerPrices([other])[0], other);
  }
});

test('rivet pricing prefers the exact article, then the approved M6 BRALO workbook row, then its recorded import', () => {
  const exact = {...shortRivet,prices:rub(10)};
  const approvedCopy = {...longRivet,prices:rub(11)};
  const priced = {...bralo,prices:rub(12)};
  assert.equal(withSmartFastenerPrices([exact,priced,approvedCopy])[0], exact);
  const [fromWorkbook] = withSmartFastenerPrices([shortRivet,approvedCopy,priced]);
  assert.equal(componentPrice(fromWorkbook), 12);
  assert.equal(componentField(fromWorkbook,'FRAME_PRICE_SOURCE').componentId, bralo.id);
  assert.match(componentField(fromWorkbook,'Источник цены'), /Метизы!H120/);
  assert.equal(componentPrice(withSmartFastenerPrices([shortRivet,approvedCopy])[0]),11);
  const unrelated = {...longRivet,prices:rub(99),fields:longRivet.fields.filter(f=>f.column!=='FRAME_PRICE_SOURCE')};
  const [fromImport] = withSmartFastenerPrices([shortRivet,unrelated]);
  assert.equal(componentPrice(fromImport), 6.3);
  assert.equal(componentField(fromImport,'FRAME_PRICE_SOURCE').origin, 'reference-import');
  assert.equal(componentField(fromImport,'FRAME_PRICE_SOURCE').cell, 'H120');
  assert.match(componentField(fromImport,'Источник цены'), /BRALO/);
});
