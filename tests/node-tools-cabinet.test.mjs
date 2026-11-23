import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { loadTs } from "./load-ts.mjs";

const { selectSmartCabinet } = await loadTs(new URL("../app/node-tools/cabinet-nodes.ts", import.meta.url));
const { CabinetNodeView } = await loadTs(new URL("../app/node-tools/cabinet-view.tsx", import.meta.url));
const { cabinets } = JSON.parse(await readFile(new URL("../public/control-cabinet-database.json", import.meta.url), "utf8"));
function fixture(power=3, count=2) {
  const input={kind:"input",calculated:true,flowRate:10,head:20,staticHead:0,workingPumpCount:1,reservePumpCount:count-1,selectedPumpId:"pump"};
  const settings={kind:"settings",stationType:"smart"};
  return {context:{input,settings,status:"ready"},pumps:[{id:"pump",manufacturer:"Fixture",model:"SMART test",power}],project:{entities:{"system-input":input,"station-settings":settings}}};
}
test("all restored SMART catalogue ranges select their own BOM for two and three pumps",()=>{
  for(const cabinet of cabinets){
    for(const power of new Set([cabinet.powerMinKw,(cabinet.powerMinKw+cabinet.powerMaxKw)/2,cabinet.powerMaxKw])) {
      const result=selectSmartCabinet(fixture(power,cabinet.pumpCount),{smartCabinets:cabinets},"test");
      assert.equal(result.status,"ready");assert.equal(result.cabinet.id,cabinet.id);
      assert.equal(result.cabinet.items.length,cabinet.items.length);assert.equal(result.price,cabinet.currentTotal);
    }
  }
});
test("SMART cabinet rejects missing power, excess power, absent catalogue, unsupported counts and station types",()=>{
  for(const power of [null,0,-1,NaN,Infinity,7.51,11]) assert.equal(selectSmartCabinet(fixture(power),{smartCabinets:cabinets},"test").cabinet,null);
  for(const count of [1,4]) assert.equal(selectSmartCabinet(fixture(3,count),{smartCabinets:cabinets},"test").cabinet,null);
  assert.equal(selectSmartCabinet(fixture(),null,"test").cabinet,null);
  const other=fixture();other.context.settings.stationType="fire";
  assert.equal(selectSmartCabinet(other,{smartCabinets:cabinets},"test").status,"unsupported");
  const unconfirmed=fixture();unconfirmed.context.input.calculated=false;
  assert.equal(selectSmartCabinet(unconfirmed,{smartCabinets:cabinets},"test").cabinet,null);
});
test("unknown component prices stay unknown in total and BOM; rendering includes both component groups",()=>{
  const resource=structuredClone({smartCabinets:cabinets}),original=JSON.stringify(resource);
  const selected=selectSmartCabinet(fixture(),resource,"test");
  assert.equal(JSON.stringify(resource),original);
  const cabinet=resource.smartCabinets.find(c=>c.id===selected.cabinet.id);
  cabinet.items[0].currentCost=null;
  const result=selectSmartCabinet(fixture(),resource,"test");
  assert.equal(result.price,null);assert(result.issues.some(i=>i.key==="price"));
  const html=renderToStaticMarkup(createElement(CabinetNodeView,{data:result}));
  assert(html.includes(cabinet.name));assert(html.includes("Динамические комплектующие"));assert(html.includes("Статические комплектующие"));assert(html.includes("Требует уточнения"));
});
