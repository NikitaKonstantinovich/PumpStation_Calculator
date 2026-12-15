import type { InsertPart } from "../component-insert-calculations";
import stockEnds from "../../data/thread-ends.json";
import type { ConnectionPoint } from "./insertion-types";
import { pipeThreadDesignation } from "./line-types";

type ThreadEnd = Pick<InsertPart, "id" | "dn" | "lengthMm" | "thread" | "threadGender" | "threadLengthMm">;
type Mount = Pick<ConnectionPoint, "thread" | "gender" | "threadDepthMm" | "source">;
const stock = new Map(stockEnds.rows.map(row => [row.id, row]));
const shortThreadLengthMm = new Map([[15, 9], [20, 10.5], [25, 11], [32, 13], [40, 15], [50, 17]]);

/** Lay out the selected weld-on end using its free face and usable thread length. */
export function threadEndMount(part: ThreadEnd, source: string): Mount {
  const { thread, threadGender, threadLengthMm, lengthMm } = part;
  const end = stock.get(part.id);
  const catalogueMatch = threadGender === "male" && end?.dn === part.dn && end.thread === thread && end.lengthMm === lengthMm;
  const steel = catalogueMatch && end.material === "st20";
  const newkey = catalogueMatch && end.manufacturer === "NEWKEY";
  const gThread = pipeThreadDesignation(thread ?? undefined)
    ?? (steel || newkey ? pipeThreadDesignation(`G${thread}`) : undefined);
  const designation = gThread ?? thread;
  const depth = threadLengthMm ?? (steel || newkey ? shortThreadLengthMm.get(part.dn) : undefined);
  const threadDepthMm = gThread && depth && lengthMm && depth > 0 && depth < lengthMm
    ? depth : undefined;
  const assumption = threadDepthMm && threadLengthMm == null
    ? `${newkey ? "Для NK-NE предварительно принята цилиндрическая резьба G. " : ""}Заход для компоновки ограничен длиной короткой резьбы до сбега по ГОСТ 3262-75, табл. 4 (${threadDepthMm} мм).`
    : undefined;
  return { ...(designation && { thread: designation }), ...(threadGender && { gender: threadGender }),
    ...(threadDepthMm && { threadDepthMm }), source: [source, assumption].filter(Boolean).join(" ") };
}
