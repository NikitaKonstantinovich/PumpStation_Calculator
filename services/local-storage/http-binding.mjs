import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import { projectService } from "./store.mjs";

const keyHeader = "x-psc-project-store-key";

export async function startProjectStoreBinding(pool) {
  const key = randomBytes(32).toString("hex");
  const expected = Buffer.from(key);
  const handle = projectService(pool);
  const server = createServer(async (request, response) => {
    const supplied = request.headers[keyHeader];
    if (typeof supplied !== "string" || Buffer.byteLength(supplied) !== expected.length ||
        !timingSafeEqual(Buffer.from(supplied), expected)) {
      response.writeHead(403, { Connection: "close" }).end();
      return;
    }
    if (request.method !== "POST" || request.url !== "/") {
      response.writeHead(404, { Connection: "close" }).end();
      return;
    }
    try {
      const result = await handle({ json: () => json(request) });
      const body = Buffer.from(await result.arrayBuffer());
      response.writeHead(result.status, {
        "Content-Type": "application/json",
        "Content-Length": body.length,
        Connection: "close",
      }).end(body);
    } catch (error) {
      console.error("Project store HTTP response failed", error instanceof Error ? error.name : "Error");
      if (response.headersSent) response.destroy();
      else response.writeHead(503, { Connection: "close" }).end();
    }
  });
  // An ephemeral loopback listener serves only Workerd's authenticated binding.
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    binding: {
      external: {
        address: "127.0.0.1:" + server.address().port,
        http: { injectRequestHeaders: [{ name: keyHeader, value: key }] },
      },
    },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}
