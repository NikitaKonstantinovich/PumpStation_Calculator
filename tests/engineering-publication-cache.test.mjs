import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

const auth = new URL("../app/auth-server.ts", import.meta.url);
const replacements = { [auth.href]: "let current; export const db=()=>current; export const useDatabase=value=>{current=value;};" };
const { useDatabase } = await loadTs(auth, replacements);
const { readProgram } = await loadTs(new URL("../app/engineering/publication-server.ts", import.meta.url), replacements);
const { runPlan } = await loadTs(new URL("../app/engineering/engine.ts", import.meta.url));
const schema = await readFile(new URL("../drizzle/0015_engineering_graphs.sql", import.meta.url), "utf8");

test("installed collector-flow formula follows the common duty and preserves custom publications", async t => {
  const store = fixture(t);
  store.sql.exec(await readFile(new URL("../drizzle/0016_station_instruments.sql", import.meta.url), "utf8"));
  useDatabase(store.database);
  const factory = await readProgram("engineering-station-v2");
  const config = {type: "suction", stationType: "combined", primary: {flow: 50}, secondary: {flow: 80}, simultaneous: false};
  const duty = (program, c) => runPlan(program.plans.collectorFlow, {c}).value;
  assert.equal(duty(factory, config).flow, 80);
  assert.equal(duty(factory, {...config, simultaneous: true}).flow, 130);
  assert.equal(duty(factory, {...config, secondary: {flow: null}}).flow, null);
  assert.equal(duty(factory, {...config, stationType: "fire", jockey: true, simultaneous: true}).flow, 80);
  const original = JSON.parse(store.sql.prepare("SELECT program FROM engineering_versions WHERE id=?").get("engineering-station-v2").program);
  original.plans.collectorFlow.steps.find(s => s.id === "combine").expressions.flow = {literal: 99};
  store.insert("custom-duty", JSON.stringify(original));
  assert.equal(duty(await readProgram("custom-duty"), config).flow, 99);
});

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(schema);
  const payloads = [];
  const database = {
    prepare(query) {
      return { bind: (...params) => ({ first: async () => {
        const row = sql.prepare(query).get(...params);
        payloads.push(row?.program);
        return row ?? null;
      } }) };
    }
  };
  const insert = (id, program) => sql.prepare("INSERT INTO engineering_versions(id,program,author) VALUES(?,?,'fixture')").run(id, program);
  const activate = id => sql.prepare("UPDATE engineering_state SET active=? WHERE id=1").run(id);
  return { sql, database, payloads, insert, activate };
}

test("active and pinned reads resolve the current row and skip the cached program payload", async t => {
  const store = fixture(t);
  useDatabase(store.database);
  const a = JSON.stringify({ version: "a", plans: {}, args: {} });
  const b = JSON.stringify({ version: "b", plans: {}, args: {} });
  store.insert("a", a);
  store.insert("b", b);
  store.activate("a");
  const cached = await readProgram();
  assert.equal(await readProgram("a"), cached);
  store.activate("b");
  assert.deepEqual((await Promise.all([readProgram(), readProgram("a")])).map(p => p.version), ["b", "a"]);
  store.activate("a");
  assert.equal((await readProgram()).version, "a");
  assert.deepEqual(store.payloads, [a, "", b, "", a]);

  const other = fixture(t);
  useDatabase(other.database);
  other.insert("a", JSON.stringify({ version: "a", plans: {}, args: { otherDatabase: [] } }));
  assert.deepEqual((await readProgram("a")).args, { otherDatabase: [] });
});

test("a missing version, absent table or invalid program is retried on the next read", async t => {
  const store = fixture(t);
  useDatabase(store.database);
  const missing = error => error.status === 404;
  await assert.rejects(readProgram("later"), missing);
  store.insert("later", "");
  store.activate("later");
  await assert.rejects(readProgram(), SyntaxError);
  store.sql.prepare("UPDATE engineering_versions SET program=? WHERE id='later'").run(JSON.stringify({ version: "later", plans: {}, args: {} }));
  assert.equal((await readProgram("later")).version, "later");
  store.sql.exec("DROP TABLE engineering_state");
  assert.equal((await readProgram()).version, "engineering-v1");
  store.sql.exec("DELETE FROM engineering_versions WHERE id='later'");
  await assert.rejects(readProgram("later"), missing);
  store.sql.exec("DROP TABLE engineering_versions");
  await assert.rejects(readProgram("later"), /no such table/);
  assert.equal((await readProgram("engineering-v1")).version, "engineering-v1");
});
