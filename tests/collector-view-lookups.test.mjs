import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

const viewUrl = new URL("../app/node-tools/collector-view.tsx", import.meta.url);
const source = await readFile(viewUrl, "utf8");
const { CollectorNodeView } = await loadTs(viewUrl, {
  [viewUrl.href]: source.replace('from "react"', 'from "./react-test-hooks"'),
  [new URL("./react-test-hooks.ts", viewUrl).href]: `
    export const useEffect = (effect, deps) => globalThis.collectorTest.effect(effect, deps);
    export const useLayoutEffect = useEffect;
    export const useEffectEvent = fn => fn;
    export const useRef = initial => globalThis.collectorTest.ref(initial);
    export const useState = initial => [initial, () => {}];`,
  [new URL("../collector-api.ts", viewUrl).href]: "export const lookupCollector = (...args) => globalThis.collectorTest.lookup(...args);",
  [new URL("../collector-calculations.ts", viewUrl).href]: "export const configurationFingerprint = JSON.stringify;",
  [new URL("../collector-constructor.ts", viewUrl).href]: "export const CollectorConstructor = () => null;",
});

test("collector lookups keep the other request alive and ignore superseded results", async t => {
  const slots = [], effects = [], requests = [];
  let cursor = 0, projectId = "project-one";
  const card = code => ({ code, configuration: { dn: 150 }, databaseStatus: "unchecked" });
  let entity = { suction: card("suction"), discharge: card("discharge") };
  globalThis.collectorTest = {
    ref(initial) { return slots[cursor++] ??= { current: initial }; },
    effect(callback, deps) {
      const index = cursor++, previous = slots[index];
      if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
      effects.push(() => {
        previous?.cleanup?.();
        slots[index] = { deps, cleanup: callback() };
      });
    },
    lookup(code, _configuration, signal) {
      const response = Promise.withResolvers();
      requests.push({ code, signal, ...response });
      return response.promise;
    },
  };
  t.after(() => {
    for (const slot of slots) slot.cleanup?.();
    delete globalThis.collectorTest;
  });
  function render() {
    cursor = 0;
    const panel = CollectorNodeView({
      view: { collector: {
        result: { entity, project: { project: { id: projectId }, entities: { "station-settings": {} } } },
        stateBinding: { key: "collectors", active: true, editable: true, mode: "user" },
        commands: { actions: ["lookup"] }, calculations: {},
      } },
      disabled: false,
      change: (_key, value) => { entity = value; },
    });
    for (const effect of effects.splice(0)) effect();
    return panel.props.children.find(child => child?.type === "fieldset").props.children.props.onChange;
  }

  render();
  assert.deepEqual(requests.map(r => r.code), ["suction", "discharge"]);
  requests[0].resolve({ collector: null });
  await Promise.resolve();
  render();
  assert.equal(entity.suction.databaseStatus, "missing");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].signal.aborted, false);

  entity.discharge = { ...card("discharge"), configuration: { dn: 200 } };
  render();
  assert.equal(requests[1].signal.aborted, true);
  requests[1].resolve({ collector: { id: "old" } });
  await Promise.resolve();
  assert.equal(entity.discharge.databaseStatus, "unchecked");
  assert.equal(requests.length, 3);

  projectId = "project-two";
  render();
  assert.equal(requests[2].signal.aborted, true);
  requests[2].resolve({ collector: { id: "other-project" } });
  requests[3].reject(new Error("offline"));
  await Promise.resolve();
  render();
  assert.equal(entity.discharge.databaseStatus, "error");
  assert.equal(entity.discharge.databaseError, "offline");
  assert.equal(requests.length, 4, "A reported error must not trigger a retry loop");

  entity.discharge = card("updated-discharge");
  const onChange = render();
  onChange("discharge", { database: { id: "newly-saved" }, databaseStatus: "found" });
  requests[4].resolve({ collector: null });
  await Promise.resolve();
  assert.equal(entity.discharge.database.id, "newly-saved", "A pending lookup must preserve a newer write");
});
