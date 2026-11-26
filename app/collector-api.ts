import type { CollectorConfiguration } from "./collector-calculations";
import type { SavedCollector } from "./collector-project";
import { sharedToolRequest } from "./shared-tool-request";

const retryDelays = [1000, 2500, 5000];
const transientStatus = (status: number) => [408, 429, 500, 502, 503, 504].includes(status);
class CollectorRequestError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}
function responseMessage(response: Response): string {
  if (response.status === 401) return "Сеанс завершён. Войдите снова, чтобы проверить базу коллекторов.";
  if (response.status === 403) return "Нет доступа к операции с базой коллекторов.";
  if (transientStatus(response.status)) return "База коллекторов временно недоступна. Повторите проверку базы.";
  return response.ok ? "Сервер вернул неполный ответ. Повторите проверку базы коллекторов." : `Не удалось выполнить запрос к базе коллекторов (HTTP ${response.status}).`;
}
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
    const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(new DOMException("Aborted", "AbortError")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** Retry reads during a brief server restart. Writes must never be replayed automatically. */
export async function collectorRequest<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const readOnly = body === undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      const response = readOnly ? await sharedToolRequest(url, { cache: "no-store", signal })
        : await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
      const text = await response.text();
      let data: unknown;
      try { data = JSON.parse(text); }
      catch { throw new CollectorRequestError(responseMessage(response), response.ok || transientStatus(response.status)); }
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new CollectorRequestError(responseMessage(response), response.ok || transientStatus(response.status));
      if (!response.ok) {
        const message = "error" in data && typeof data.error === "string" && data.error.trim() ? data.error : responseMessage(response);
        throw new CollectorRequestError(message, transientStatus(response.status));
      }
      return data as T;
    } catch (error) {
      if (signal?.aborted || error instanceof Error && error.name === "AbortError") throw error;
      const retryable = error instanceof CollectorRequestError ? error.retryable : error instanceof TypeError;
      if (readOnly && retryable && attempt < retryDelays.length) { await wait(retryDelays[attempt], signal); continue; }
      if (error instanceof TypeError) throw new Error("Не удалось связаться с базой коллекторов. Проверьте соединение и повторите проверку базы.");
      throw error;
    }
  }
}

export async function lookupCollector(code: string, configuration: CollectorConfiguration, signal?: AbortSignal): Promise<{ collector: SavedCollector | null }> {
  const deadline = AbortSignal.timeout(15_000);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const url = `/api/collectors?code=${encodeURIComponent(code)}&configuration=${encodeURIComponent(JSON.stringify(configuration))}`;
  const data = await collectorRequest<{ collector: SavedCollector | null }>(url, undefined, requestSignal).catch(error => {
    if (deadline.aborted && !signal?.aborted) throw new Error("Сервер не ответил за 15 секунд. Повторите проверку базы.");
    throw error;
  });
  if (!Object.hasOwn(data, "collector") || data.collector !== null && (typeof data.collector !== "object" || typeof data.collector.id !== "string")) throw new Error("Сервер вернул неполные сведения о коллекторе. Повторите проверку базы.");
  return data;
}
