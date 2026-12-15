import type { Document, Field } from "../engineering/schema";
import type { Plan, Trace } from "../engineering/engine";
import type { UserRole } from "../user-types";
export type Values = Record<string, unknown>;
export type Diagnostic = {
  key: string;
  node: string;
  message: string;
  severity: "error" | "warning";
  code?: "calculation-input" | "velocity-exceeded";
};
export const diagnosticKey = (issue: Diagnostic) => JSON.stringify([issue.node, issue.key, issue.severity, issue.message]);
export type ParameterBinding = {
  key: string;
  toolId?: string;
  field: Field;
  permission: "input" | "options" | "all";
  editable: boolean;
  active: boolean;
  origin: string;
  value: unknown;
  node: string;
  mode?: "user" | "fixed" | "computed" | "source";
  source?: {registry:"workspace2"|"base-values";attribute:string};
};
export type ParameterWrite = { binding: ParameterBinding; value: unknown };
export type View = {
  kind: "form" | "section" | "grid" | "field" | "condition" | "message" | "table" | "select" | "pump-card" | "hydraulic-chart" | "pump-detail" | "dn-calculator" | "collector-constructor" | "specification" | "component-masses" | "station-results" | "station-geometry" | "cabinet-configurator";
  node: string;
  label: string;
  rows?:Record<string,unknown>[];
  options?:{value:string;label:string}[];
  columnsSpec?:{key:string;label:string;unit?:string}[];
  selection?:{snapshotId:string;requestKey:string;variantId:string|null;valid:boolean;stale?:boolean;message?:string};
  total?:number;
  children?: View[];
  binding?: ParameterBinding;
  clearBindings?: ParameterBinding[];
  compatibleClearValues?: Record<string, Record<string, string[]>>;
  chart?: import("./hydraulic-nodes").HydraulicChartData;
  geometry?: import("./geometry-nodes").GeometryViewData;
  detail?: import("./pump-detail-data").PumpDetailData;
  cardPresentation?: import("./pump-card-presentation").CardPresentation;
  dn?: import("./dn-nodes").DnResult;
  cabinet?: import("./cabinet-nodes").CabinetResult;
  collector?: import("./collector-nodes").CollectorViewData;
  specification?: import("./specification-nodes").SpecificationData;
  componentMasses?: import("./component-masses").ComponentMassData;
  stationResults?: import("./station-results").StationResults;
  specificationBindings?: import("./specification-nodes").SpecificationBindings;
  chartBindings?: { method?: ParameterBinding; frequency?: ParameterBinding; grid?: ParameterBinding };
  pointBindings?: { flow: ParameterBinding; head: ParameterBinding };
  widget?: string;
  columns?: number;
  collapsible?: boolean;
  visible?: boolean;
  enabled?: boolean;
  showOrigin?: boolean;
  hint?: string;
  width?: number;
  issues?: Diagnostic[];
  command?: {
    kind: "save";
    source: "workspace2";
  };
};
export type ToolTest = {
  id: string;
  name: string;
  diagram?: string;
  inputs?: Values;
  values: Values;
  role?: UserRole;
  expected?: Values;
  errors?: string[];
  tolerance?: number;
};
export type ToolDefinition = {
  id: string;
  name: string;
  category: string;
  diagram: string;
  order?:number;
  enabled?:boolean;
  workspaceVisible?:boolean;
  tests: ToolTest[];
};
export type ToolDocument = Document & {
  pumpCardSchema?: number;
  pumpSpacingSchema?: number;
  electricalKitSchema?: number;
  stationResultsSchema?: number;
  secondaryTools?: Record<string, { selection: string; chart: string; card: string }>;
  tools: ToolDefinition[];
  product?:{root:string;controls?:ProductControls};
};
/** A flattened parameter node is stable across renaming tools and labels. */
export type ProductControls = Partial<Record<"geometry" | "pressure", {toolId:string;node:string}>>;
export type ToolProgram = {
  algorithmId?: string;
  version: string;
  product?:{root:string;dependencies:Record<string,string[]>;controls?:ProductControls};
  tools: Omit<ToolDefinition, "tests">[];
  plans: Record<string, Plan>;
};
export type ToolContext = {
  projectName?: string;
  stored?: Values;
  values: Values;
  defaults: Values;
  role: UserRole;
  algorithmVersion?:string;
  resources?:{pump_catalog_v2?:import("./catalog-schema").CatalogSnapshot;station_catalog?:import("./station-catalog").StationCatalogResources};
};
export type Evaluation = {
  value: unknown;
  view: View;
  issues: Diagnostic[];
  bindings: ParameterBinding[];
  trace: Trace;
};
export type SavedTool = {
  version: string;
  values: Values;
  baseVersions: Record<string, string>;
  sourceVersions?:Record<string,string>;
};
export type WorkspaceData = {
  schema: 1;
  algorithmId?: string;
  product?:{algorithmId?:string;version:string;baseVersions:Record<string,string>;sourceVersions?:Record<string,string>};
  tools: Record<string, SavedTool>;
};
export type TestResult = {
  inputs?: Values;
  expected?: unknown;
  actual?: unknown;
  node?: string;
  id: string;
  name: string;
  passed: boolean;
  message: string;
};
export const ROOT = "tools";
export const API = "/api/admin/node-tools";
export const safeId = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z_][\w.-]{0,95}$/.test(v) && !["constructor", "prototype", "__proto__"].includes(v);
