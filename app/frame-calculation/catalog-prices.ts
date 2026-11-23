import completion from "../../data/frame-price-completion.json";
import profileBolt from "../../data/channel-profile-bolt.json";
import pumpBolt from "../../data/channel-pump-bolt.json";
import type { ComponentItem } from "../component-database-types";

/** Fill only missing prices in a fresh catalogue. Saved snapshots stay immutable. */
export function withFramePrices(input:ComponentItem[],includeSupplements=true):ComponentItem[]{
 const map=new Map(input.map(i=>[i.id,i]));
 if(includeSupplements)for(const item of [...completion.items,profileBolt,pumpBolt])if(!map.has(item.id))map.set(item.id,item);
 return [...map.values()].map(item=>{
  const update=completion.updates.find(u=>u.id===item.id&&u.catalogId===item.catalogId&&u.family===item.family);
  if(!update||item.prices.length)return item;
  const replaced=new Set(update.fields.map(f=>f.column));
  return {...item,prices:structuredClone(update.prices),fields:[...item.fields.filter(f=>!replaced.has(f.column)),...structuredClone(update.fields)]};
 });
}
