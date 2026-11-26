import { GraphEquality } from "../graph-value";
import { clockInputs, contextMatches, reusePorts } from "./incremental-ports";
import type { Plan, Step } from "../engineering/engine";
import type { Expr } from "../engineering/expression";
import type { Edge, Field } from "../engineering/schema";
import type { ToolContext, ToolProgram, Values } from "./schema";
import { pruneProductParameters } from "./product";

/** Normalize both archived plans and newly compiled plans on the execution copy. */
export function parameterExecutionPlan(plan: Plan, pressureNode?: string): Plan {
  const prepared = pruneProductParameters(plan);
  if (pressureNode?.endsWith("/pressureChecksEnabled")) {
    const step = prepared.steps.find(candidate => candidate.id === pressureNode);
    const parameter = step?.parameter;
    if (step?.operation === "parameter" && parameter?.source?.mode === "user" && parameter.key === "pressureChecksEnabled" &&
      parameter.field.kind === "boolean" && parameter.field.meaning === "flag" && parameter.field.initial === true) {
      step.parameter = { ...parameter, field: { ...parameter.field, initial: false } };
    }
  }
  return prepared;
}

type Port = {
  field: Field; edge?: Edge; literal: unknown; supplied: boolean; expression?: Expr; refs: string[];
};
export type ExecutionStep = { step: Step; ports: Map<string, Port>; operation: object };
export type Entry = { plan: Plan; steps: Map<string, ExecutionStep> };

function expressionInputs(expression?: Expr) {
  const keys = new Set<string>();
  function visit(expr: Expr) {
    if ("input" in expr) keys.add(expr.input);
    else if ("args" in expr) expr.args.forEach(visit);
  }
  if (expression) visit(expression);
  return [...keys];
}

/** The publication contains port slices. Two slices may expose different outputs
 * of the same operation. Intern its input contract and each port separately. */
export class ProductGraph {
  private readonly ports = new Map<string, Port>();
  private readonly operations = new Map<string, object>();
  readonly entries = new Map<string, Entry>();
  private readonly predicates = new WeakMap<Step, Entry>();

  private prepare(step: Step, tool: string): ExecutionStep {
    const owner = step.id === "source" || step.id === "result" ? tool : "";
    const ports = new Map<string, Port>();
    for (const field of step.fields) {
      const key = field.key, edge = step.links.find(link => link.input === key);
      const supplied = Object.hasOwn(step.values, key);
      const literal = supplied ? step.values[key] : field.initial;
      const expression = step.expressions[key];
      const signature = JSON.stringify([owner, step.id, step.operation, field, edge, supplied, typeof literal, literal, expression]);
      let port = this.ports.get(signature);
      if (!port) {
        port = { field, edge, literal, supplied, expression, refs: expressionInputs(expression) };
        this.ports.set(signature, port);
      }
      ports.set(key, port);
    }
    const inputs = step.fields.filter(field => field.direction !== "output");
    const signature = JSON.stringify([owner, step.id, step.operation, step.parameter, inputs, inputs.map(f => ports.get(f.key)?.edge)]);
    let operation = this.operations.get(signature);
    if (!operation) this.operations.set(signature, operation = {});
    return { step, ports, operation };
  }

  add(plan: Plan, tool: string) {
    const entry = { plan, steps: new Map(plan.steps.map(step => [step.id, this.prepare(step, tool)])) };
    this.entries.set(tool, entry);
    return entry;
  }

  predicate(entry: Entry, guard: Step, result: Step) {
    let probe = this.predicates.get(guard);
    if (!probe) {
      const steps = new Map(entry.steps);
      steps.set("result", this.prepare(result, guard.id));
      probe = { plan: entry.plan, steps };
      this.predicates.set(guard, probe);
    }
    return probe;
  }
}

// Only storage-backed publications have an immutable version contract. Editor
// programs may change in place between two independent preview calculations.
const publications = new WeakSet<ToolProgram>();
const graphs = new WeakMap<ToolProgram, ProductGraph>();
export function publishedProgram(program: ToolProgram) {
  publications.add(program);
  return program;
}

export function publicationGraph(program: ToolProgram) {
  let graph = graphs.get(program);
  if (!graph) {
    graph = new ProductGraph();
    for (const [tool, plan] of Object.entries(program.plans)) {
      graph.add(parameterExecutionPlan(plan, program.product?.controls?.pressure?.node), tool);
    }
    if (publications.has(program)) graphs.set(program, graph);
  }
  return graph;
}

type Outcome = { value: unknown } | { error: unknown };
type Sample = { context: ToolContext; inputs: Values; keys: string[]; validity?:string; outcome: Outcome };
type Samples = Map<object, Sample[]>;
export type CalculationSnapshot = ReadonlyMap<object, readonly Sample[]>;

/** Each pass writes a new generation. A snapshot never references its predecessor. */
export class Calculation {
  private readonly results: Samples = new Map();
  private readonly equality = new GraphEquality();
  constructor(private readonly previous?: CalculationSnapshot) {}
  snapshot(): CalculationSnapshot { return this.results; }

  reuse<T>(identity: object, context: ToolContext, inputs: Values, calculate: () => T, operation?: string): T {
    const samples = this.results.get(identity);
    const keys = Object.keys(inputs);
    const match = samples?.find(sample => sample.context === context && sample.keys.length === keys.length &&
      keys.every((key, index) => sample.keys[index] === key && Object.is(inputs[key], sample.inputs[key])));
    let outcome = match?.outcome;
    if (!outcome) {
      const same = this.equality.same;
      const validity=clockInputs(operation,inputs);
      const prior = operation && this.previous?.get(identity)?.find(s => s.validity===validity && "value" in s.outcome && contextMatches(operation,s.context,context,same));
      try {
        let value:T;
        if (prior && "value" in prior.outcome) {
          if (same(prior.inputs,inputs)) value = prior.outcome.value as T;
          else {
            const reused = reusePorts(operation!,prior.inputs,inputs,prior.outcome.value as Values,same);
            value = reused === undefined ? calculate() : reused as T;
          }
        } else value = calculate();
        // Reconcile independent output ports, including outputs of a clock-sensitive
        // operation re-evaluated for a collector's 30-day validity.
        if (prior && "value" in prior.outcome) {
          const before = prior.outcome.value;
          if (same(before,value)) value = before as T;
          else if (operation !== "port" && before && value && typeof before === "object" && typeof value === "object") {
            const next = {...value} as Values;
            for (const key of Object.keys(next)) if (same((before as Values)[key],next[key])) next[key]=(before as Values)[key];
            value=next as T;
          }
        }
        outcome = { value };
      } catch (error) { outcome = { error }; }
      const sample = { context, inputs, keys, validity, outcome };
      if (samples) samples.push(sample);
      else this.results.set(identity, [sample]);
    }
    if ("error" in outcome) {
      const error = outcome.error;
      // Preserve domain errors and their status without exposing the cached instance.
      throw error instanceof Error ? Object.create(Object.getPrototypeOf(error), Object.getOwnPropertyDescriptors(error)) : error;
    }
    return outcome.value as T;
  }
}
