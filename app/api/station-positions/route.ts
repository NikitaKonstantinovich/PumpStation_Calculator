import { currentUser, json } from "../../auth-server";
import { guardDisabledBetaFeature } from "../../release-server";
import { storageOperation } from "../../project-storage-server";
import type { ProjectConfig } from "../../project-config";
import { findStationPosition, writeStationPosition } from "../../station-position-store-server";
import { toolDefaults, toolProgram, toolResources, ToolError } from "../../node-tools/storage-server";
import { productContexts } from "../../node-tools/product-state";
import { evaluateProduct } from "../../node-tools/runtime";
import { resultView, stationPositionKey } from "../../node-tools/station-results";
import { algorithmForProject } from "../../node-tools/algorithm-schema";
import { safeId } from "../../node-tools/schema";

const reply = (body: unknown, status = 200) => json(body, status, {"Cache-Control":"private, no-store"});
async function handle(request: Request) {
  const denied = await guardDisabledBetaFeature(request);
  if (denied) return denied;
  const user = await currentUser(request);
  if (!user) return reply({error:"Требуется вход."}, 401);
  const url = new URL(request.url), key = url.searchParams.get("key");
  if (!key || !/^[a-f0-9]{64}$/.test(key)) return reply({error:"Неизвестная конфигурация установки."}, 400);
  if (request.method === "GET") return reply({position: await findStationPosition(key)});
  const origin = request.headers.get("origin");
  if ((origin && origin !== url.origin) || request.headers.get("sec-fetch-site") === "cross-site") return reply({error:"Недопустимый источник запроса."}, 403);
  const body: unknown = await request.json();
  if (!body || typeof body !== "object" || Array.isArray(body)) return reply({error:"Проверьте параметры позиции."}, 400);
  const {action, projectId, toolId, priceKopecks, revision, projectName} = body as Record<string, unknown>;
  if ((action !== "create" && action !== "refresh") || typeof projectId !== "string" || !projectId || projectId.length > 160 || !safeId(toolId)
    || typeof priceKopecks !== "number" || !Number.isSafeInteger(priceKopecks) || priceKopecks < 0 || typeof projectName !== "string"
    || (action === "refresh" && !(typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0))) return reply({error:"Проверьте параметры позиции."}, 400);
  // Re-evaluate the owner's saved graph with its pinned catalogues. The browser supplies only the expected result.
  const saved = await storageOperation(user.id, {action:"load", id:projectId});
  if (!saved.ok) return saved;
  const {config} = await saved.json() as {config: ProjectConfig};
  const workspace = config.workspace2, pin = workspace?.product;
  if (!pin || config.project.name !== projectName) throw new ToolError("Дождитесь сохранения текущего проекта и повторите операцию.", 409);
  const program = await toolProgram(pin.version, algorithmForProject(workspace), false);
  if (!program.tools.some(t => t.id === toolId && t.enabled !== false) ||
    !program.plans[toolId]?.steps.some(s => s.id.startsWith(toolId + "/") && s.operation === "ui.stationResults"))
    throw new ToolError("В сохранённой версии проекта отсутствует инструмент результатов.", 409);
  const [base, catalogs] = await Promise.all([toolDefaults(pin.baseVersions), toolResources(program, pin.sourceVersions, pin.baseVersions)]);
  const evaluation = evaluateProduct(program, toolId, productContexts(program, workspace, base.defaults, user.role, catalogs.resources, config.project.name));
  const result = resultView(evaluation.view, "station-results")?.stationResults;
  if (!result || result.price === null) throw new ToolError("В сохранённом проекте стоимость ещё не рассчитана полностью.", 422);
  if (Math.round(result.price * 100) !== priceKopecks || await stationPositionKey(result.identity) !== key)
    throw new ToolError("Состав или цена отличаются от сохранённого расчёта. Дождитесь сохранения и повторите операцию.", 409);
  return reply({position: await writeStationPosition(action, key, config.project.name, result, typeof revision === "number" ? revision : undefined)}, action === "create" ? 201 : 200);
}
async function dispatch(request: Request) {
  try { return await handle(request); }
  catch (error) {
    if (error instanceof ToolError) return reply({error:error.message}, error.status);
    if (error instanceof SyntaxError) return reply({error:"Некорректный запрос."}, 400);
    console.error("Station position", request.method, error instanceof Error ? error.message : "Error");
    return reply({error:"Не удалось обратиться к базе насосных установок. Повторите операцию."}, 503);
  }
}
export const GET = dispatch;
export const POST = dispatch;
