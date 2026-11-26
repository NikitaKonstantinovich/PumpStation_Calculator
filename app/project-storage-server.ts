import { env } from "cloudflare:workers";

type StorageEnvironment = { PROJECT_STORE?: Fetcher; PROJECT_LIMIT_BYTES?: string };
export const projectStoreBinding = () => (env as StorageEnvironment).PROJECT_STORE;
export const projectLimit = () => Number((env as StorageEnvironment).PROJECT_LIMIT_BYTES || 10_000_000);
export async function storageOperation(owner: string, command: Record<string,unknown>) {
  const store = projectStoreBinding();
  const headers = {"Content-Type":"application/json","Cache-Control":"private, no-store"};
  if (!store) return Response.json({error:"Локальная база PostgreSQL проектов не подключена."},{status:503,headers});
  try {
    const response = await store.fetch("http://project-store.internal/", {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({...command,owner}),
    });
    const body = await response.arrayBuffer();
    return new Response(body,{status:response.status,headers});
  } catch (error) {
    console.error("Project storage binding failed", command.action, error instanceof Error ? error.name : "Error");
    return Response.json({error:"Связь с хранилищем проектов прервалась. Повторите операцию."},{status:503,headers});
  }
}
