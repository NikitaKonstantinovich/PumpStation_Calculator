const PAGE_SIZE = 24;

/** Read an immutable snapshot in order and bound the size of each D1 response. */
export async function* readCatalogChunks<T extends { ordinal: number }>(
  readPage: (after: number, size: number) => Promise<{ results?: T[]; success?: boolean }>,
  damaged = () => new Error("Не удалось прочитать фрагменты снимка")
): AsyncGenerator<T> {
  let after = -1;
  for (;;) {
    const page = await readPage(after, PAGE_SIZE);
    if (page.success === false || !Array.isArray(page.results) || page.results.length > PAGE_SIZE) throw damaged();
    for (const chunk of page.results) {
      if (chunk.ordinal !== after + 1) throw damaged();
      after = chunk.ordinal;
      yield chunk;
    }
    if (page.results.length < PAGE_SIZE) return;
  }
}
