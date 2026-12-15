import { replaceFasteners, type FastenerComponent } from "../../fastener-cards";
import { reonValveItems } from "../../reon-valves";
import { reonVibrationItems } from "../../reon-vibration";
import { currentUser, json, sha256 } from "../../auth-server";
import { guardDisabledBetaFeature } from "../../release-server";
import { currentInsertCatalog, currentInsertSource } from "../../component-insert-catalog-server";
import { insertion3d, insertionGeometryContext } from "../../component-insert-3d-server";
import { readSavedInsertions, savedInsertionComponent } from "../../component-insert-store-server";
import { suctionCatalogBase } from "../../suction-catalog";
import { readThreadedUnions } from "../../threaded-unions-server";
import { isReplacedBindingItem } from "../../threaded-union-card";
import { lineGeometry } from "../../line-geometry-catalog";
import binding from "../../../public/binding-components.json";
import type { LineCatalog } from "../../model-editor/line-types";
import type { InsertCalculation } from "../../component-insert-calculations";
import { fastenerCatalog } from "../../fastener-catalog";
import { readFrameCatalog } from "../../frame-calculation/catalog-store-server";
import { geometryAccessError } from "../../geometry-access-server";
import { BaseValuesError, resolveBaseVersions } from "../../base-values-server";

/** Read-only selected geometry. No calculation/export or client-supplied geometry is trusted. */
export async function POST(request: Request) {
  const denied = await guardDisabledBetaFeature(request); if (denied) return denied;
  const access = geometryAccessError(await currentUser(request)); if (access) return access;
  if (request.headers.get("sec-fetch-site") === "cross-site" || request.headers.get("origin") && request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "Недопустимый источник запроса." }, 403);
  try {
    const raw = await request.text(); if (raw.length > 100000) return json({ error: "Запрос слишком большой." }, 413);
    const body = JSON.parse(raw);
    if (!Array.isArray(body.ids) || body.ids.length > 1000 || body.ids.some((id: unknown) => typeof id !== "string" || !id || id.length > 240)) return json({ error: "Некорректный список оборудования." }, 400);
    const applied = body.baseVersions === undefined ? undefined : await resolveBaseVersions(body.baseVersions);
    const source = await currentInsertSource(), catalog = await currentInsertCatalog(source, applied), context = insertionGeometryContext(source, catalog);
    const [saved, frames, unions] = await Promise.all([readSavedInsertions(true), readFrameCatalog(), readThreadedUnions()]);
    const frameHardware = frames.items.filter(item => item.catalogId === "метизы");
    const imported = [...binding.items, ...source.items].filter(item => !isReplacedBindingItem(item));
    const fasteners = source.items.filter((item): item is FastenerComponent => "productCard" in item && item.productCard === "fastener");
    const items = new Map(replaceFasteners([...imported, ...suctionCatalogBase, ...unions, ...reonValveItems, ...reonVibrationItems, ...saved.map(savedInsertionComponent), ...frameHardware], fasteners).map(item => [item.id, item]));
    const result: LineCatalog = { version: 1, revision: catalog.version, items: {}, issues: [], fasteners: fastenerCatalog([...items.values()],true) };
    for (const id of new Set<string>(body.ids)) {
      const item = items.get(id); if (!item) { result.issues.push(`Нет записи каталога: ${id}`); continue; }
      try {
      const geometry = lineGeometry(item, catalog, context);
      const record = saved.find(r => id === `calculated-insertion:${r.id}`);
      if (record) {
        try {
          const template = await insertion3d(JSON.parse(record.calculation_json) as InsertCalculation, source, catalog, record, 0);
          Object.assign(geometry, { template, shape: undefined, length: template.geometry.totalLengthMm, ports: template.geometry.ports, bounds: template.geometry.bounds, issues: [...template.issues, ...template.warnings], fidelity: template.status === "incomplete" ? "outline" : "parametric", source: `Сохранённый расчёт ${record.id}, ревизия ${record.revision}` });
        } catch (error) { geometry.issues.push(error instanceof Error ? error.message : "Не удалось восстановить сохранённую вставку"); }
      }
      result.items[id] = geometry;
      } catch (error) { result.issues.push(`${id}: ${error instanceof Error ? error.message : "Не удалось прочитать размеры"}`); }
    }
    result.revision = await sha256(JSON.stringify([catalog.version, result.items, result.issues, result.fasteners]));
    return json(result, 200, { "Cache-Control": "no-store" });
  } catch (error) { return json({ error: error instanceof Error ? error.message : "Не удалось загрузить геометрию обвязки." }, error instanceof BaseValuesError ? error.status : 503, { "Cache-Control": "no-store" }); }
}
