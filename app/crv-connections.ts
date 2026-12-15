import data from "../data/crv-connections.json";
import type { Pump } from "./pump-catalog";

type Connection = {id:string; name:string; dn:number; pn:number; options?:number[]};
const byId = new Map(Object.entries(data as Record<string,Connection>).flatMap(([article,row]) => {
  const entry = {...row,article};
  return [[row.id,entry],[`VANDJORD:CRV:${article}`,entry]] as const;
}));
export const isCrv = (pump:Pump) => pump.manufacturer==="VANDJORD" && pump.series==="CRV" && pump.type==="vertical_multistage";

export function crvConnection(id:string|undefined,pump?:Pump) {
  const row = id && byId.get(id);
  if (!row || pump && (!isCrv(pump) || pump.manualEntry || pump.id!==id || pump.article!==row.article ||
      pump.model!==row.name || pump.execution && pump.execution!==row.name)) return;
  return row;
}

export function crvCatalogPort(id:string|undefined,side:"inlet"|"outlet",pump?:Pump) {
  const row=crvConnection(id,pump);
  if (!row) return;
  const port=pump?.[side];
  const type=port?.connection_type??port?.type??port?.connection;
  if (type && !["round_flange","flange","flanged"].includes(String(type))) return;
  const stated=port?.dn??pump?.[side==="inlet"?"inletDn":"outletDn"];
  const options=Array.isArray(port?.dn_options)?port.dn_options:row.options;
  const dn=typeof stated==="number" && stated>0 ? stated : row.dn;
  if (options?.length && !options.includes(dn)) return;
  const pressures=[port?.maxPressure,port?.pn_nominal_bar,port?.max_working_pressure_bar].filter((p):p is number=>typeof p==="number"&&Number.isFinite(p)&&p>0);
  const inletLimit=port?.maxInletPressure??port?.max_inlet_pressure_bar;
  return {dn,connection:"flanged" as const,shape:"round" as const,maxPressure:Math.min(row.pn,...pressures),
    maxInletPressure:typeof inletLimit==="number" && Number.isFinite(inletLimit) && inletLimit>0 ? inletLimit : null,
    source:`VANDJORD CRV, арт. ${row.article}. ${row.options?.length?`Мультифланец DN ${row.options.join("/")} (в модели производителя DN ${row.dn}). `:""}Фланец PN ${row.pn} по каталогу исполнения.`};
}
