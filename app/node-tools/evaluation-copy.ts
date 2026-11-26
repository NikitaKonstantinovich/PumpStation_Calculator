import type { Evaluation } from "./schema";

// Only getters created here may be resolved by the JSON trace transport.
const deferredFields = new WeakSet<() => unknown>();
export function isEvaluationField(get: (() => unknown) | undefined) {
  return !!get && deferredFields.has(get);
}

/** A reader can edit its result without writing into another window or the
 * execution cache. Most readers only open a few branches of the catalog/trace.
 * Keep aliases inside each read and return ordinary, structured-clonable data. */
export function consumerEvaluation(evaluation: Evaluation): Evaluation {
  const copies = new WeakMap<object, object>();
  function copy(value: unknown): unknown {
    if (!value || typeof value !== "object") return value;
    const known = copies.get(value);
    if (known) return known;
    const proto = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) {
      const result = structuredClone(value);
      copies.set(value, result);
      return result;
    }
    const result = Array.isArray(value) ? new Array(value.length) : Object.create(proto);
    copies.set(value, result);
    for (const [key, child] of Object.entries(value)) {
      const assign = (v: unknown) => Object.defineProperty(result, key, { value: v, enumerable: true, configurable: true, writable: true });
      if (!child || typeof child !== "object") assign(child);
      else {
        const get = () => {
          const v = copy(child);
          assign(v);
          return v;
        };
        deferredFields.add(get);
        Object.defineProperty(result, key, { get, set: assign, enumerable: true, configurable: true });
      }
    }
    return result;
  }
  return copy(evaluation) as Evaluation;
}
