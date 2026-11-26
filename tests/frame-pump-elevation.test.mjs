import test from "node:test";
import assert from "node:assert/strict";
import { load, resources } from "./fixtures/station-specification.mjs";
import { pump, mount, inputs } from "./fixtures/channel-frame.mjs";

const { calculateChannelFrame } = await load("frame-calculation/channel");
const { layoutFrame } = await load("frame-calculation/layout");
const { DEFAULT_FRAME_RULES } = await load("frame-calculation/types");
const { pumpPortElevations, offsetPumpSides } = await load("frame-calculation/pump-port-elevations");

test("only horizontal nozzles of known height trigger centering, with the actual branch diameters and seats", () => {
  const primary = resources.pumps.find(p => p.model === "CDM65-3" && p.manufacturer === "CNP");
  const secondary = resources.pumps.find(p => p.model === "CDM5-12" && p.manufacturer === "CNP");
  const project = {entities:{"system-input":{selectedPumpId:primary.id},"system-input-2":{selectedPumpId:secondary.id},
    "station-settings":{stationType:"fire",jockeyPump:true},
    "station-collectors":{suction:{configuration:{secondary:{},eccentric:true},calculation:{bom:[
      {role:"branch1-pipe",componentId:"big"},{role:"branch2-pipe",componentId:"small"}]}},
    discharge:{configuration:{secondary:{},eccentric:false}}}}};
  const catalog={collectorCatalog:{components:[{id:"big",kind:"pipe",outerDiameter:108},{id:"small",kind:"pipe",outerDiameter:42.4}]}};
  const diff=offsetPumpSides(project,[primary,secondary],catalog,[{liftMm:2},{liftMm:1}]);
  assert.ok(Math.abs(diff.discharge-66)<.001);
  assert.ok(Math.abs(diff.suction-98.8)<.001);
  assert.deepEqual(pumpPortElevations({id:"unknown",manufacturer:"Unknown",dimensions:{overall_height:100}}),{});
  project.entities["system-input-2"].selectedPumpId=primary.id;
  project.entities["station-collectors"].suction.configuration.eccentric=false;
  assert.deepEqual(offsetPumpSides(project,[primary],catalog),{});
});

test("a centered pump on a bent frame retains its grid and the unchanged row spacing", () => {
  const mounting={...mount.mounting,bounds:{minX:-70,maxX:70,minY:-55,maxY:95},
    holes:[-50,50].flatMap(x=>[-30,70].map(y=>({x,y,id:`${x}/${y}`,owner:"pump",diameterMm:10})))};
  const base={id:"main",name:"main",type:"vertical_multistage",count:1,circuit:1,massKg:35,spacingMm:400,mounting};
  const layout=layoutFrame([base,{...base,id:"aux",circuit:2,centerOnFrame:true}],null,null,DEFAULT_FRAME_RULES,true);
  const [main,aux]=layout.pumps;
  const holes=layout.holes.filter(h=>h.owner===aux.id);
  assert.equal(aux.x-main.x,400);
  assert.equal(aux.y,-20);
  assert.equal(Math.min(...holes.map(h=>h.y)),-50);
  assert.equal(Math.max(...holes.map(h=>h.y)),50);
  assert.notEqual(main.y,aux.y);
});

test("channel frame centers a different horizontal base and drills the new axes for both cabinet placements", () => {
  const fixing={...mount.mounting,holes:mount.mounting.holes.map(h=>({...h,clearanceMm:9}))};
  const main={...pump,count:1,mounting:{...mount,mounting:fixing}};
  const aux={...main,id:"aux",circuit:2,centerOnFrame:true,mounting:{...mount,mounting:{...fixing,
    holes:fixing.holes.map(h=>({...h,y:h.y/2+20}))}}};
  for(const cabinetSeparate of [true,false]){
    const result=calculateChannelFrame([main,aux],{...inputs,cabinetSeparate,spacings:[pump.spacing]});
    assert.equal(result.geometryStatus,"ready",JSON.stringify(result.issues));
    const {pumps,holes,widthMm,cabinet}=result.geometry;
    const own=holes.filter(h=>h.owner===pumps[1].id);
    assert.equal(Math.max(...own.map(h=>h.y))+Math.min(...own.map(h=>h.y)),widthMm);
    assert.equal(pumps[1].axisXMm-pumps[0].axisXMm,pump.spacing.mm);
    assert.ok(own.every(h=>h.valid&&h.memberId.startsWith("pump-row-")));
    assert.ok(own.every((h,i)=>h.y===pumps[1].y+aux.mounting.mounting.holes[i].y));
    if(cabinet)assert.ok(cabinet.uprightClearanceMm>=300);
  }
});
