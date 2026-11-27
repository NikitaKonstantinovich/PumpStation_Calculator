import { db } from "../auth-server";
import { INITIAL_VERSION, type Publication } from "./runtime";
import { upgradeCollectorFlowProgram } from "./collector-flow-formulas";
export class GraphError extends Error {
  constructor(message: string, readonly status = 400, readonly location?: {
    diagram: string;
    node?: string;
  }) {
    super(message);
  }
}
const defaultProgram: Publication = {
  version: INITIAL_VERSION,
  plans: {},
  args: {}
};
// Published versions are append-only. Keep one parsed program per database and
// still resolve the requested row on every read, including after a rollback.
const lastPublication = new WeakMap<ReturnType<typeof db>, { id: string; program: Publication }>();
export async function readProgram(id?: string | null): Promise<Publication> {
  if (id === INITIAL_VERSION) return defaultProgram;
  const database = db();
  const cached = lastPublication.get(database);
  const select = "SELECT v.id, CASE WHEN v.id = ? THEN '' ELSE v.program END AS program FROM engineering_versions v";
  const query = id ? select + " WHERE v.id = ?" : select + " JOIN engineering_state s ON v.id = s.active WHERE s.id = 1";
  const statement = database.prepare(query);
  let row;
  try {
    const cachedId = cached?.id ?? null;
    row = await (id ? statement.bind(cachedId, id) : statement.bind(cachedId)).first<{
      id: string;
      program: string;
    }>();
  } catch (error) {
    if (!id && /no such table: (?:main\.)?engineering_(state|versions)/i.test(String(error))) return defaultProgram;
    throw error;
  }
  if (!row) throw new GraphError("Версия инженерного графа отсутствует.", 404);
  if (cached && row.id === cached.id) return cached.program;
  const program = upgradeCollectorFlowProgram(JSON.parse(row.program) as Publication);
  lastPublication.set(database, { id: row.id, program });
  return program;
}
