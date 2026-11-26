/** Graph ports can contain undefined, ordered records and non-JSON values.
 * Memoize comparisons for this pass only. Opaque objects require identity. */
export class GraphEquality {
  private equal = new WeakMap<object, WeakSet<object>>();
  same = (a: unknown, b: unknown): boolean => {
    if (Object.is(a,b)) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    if (this.equal.get(a)?.has(b)) return true;
    const prototype = Object.getPrototypeOf(a);
    if (prototype !== Object.getPrototypeOf(b)) return false;
    if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
    if (!Array.isArray(a) && prototype !== Object.prototype && prototype !== null) return false;
    const left = Object.keys(a), right = Object.keys(b);
    if (left.length !== right.length || !left.every((key,i) => key === right[i] &&
      this.same((a as Record<string,unknown>)[key], (b as Record<string,unknown>)[key]))) return false;
    let matches = this.equal.get(a);
    if (!matches) this.equal.set(a, matches = new WeakSet());
    matches.add(b);
    return true;
  };
}
