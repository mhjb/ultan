import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.tsx";
import { applyMigrationFiles } from "./db/migrate.ts";
import { openSqlite } from "./db/sqlite.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

export async function createNodeApp() {
  const db = openSqlite(process.env.LIBRARY_DB ?? ":memory:");
  await applyMigrationFiles(db, join(root, "migrations"));
  return createApp(db, {
    bootstrapAdminEmail: process.env.BOOTSTRAP_ADMIN_EMAIL,
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
    visionApiKey: process.env.VISION_API_KEY,
    aiGatewayUrl: process.env.AI_GATEWAY_URL,
    aiGatewayToken: process.env.AI_GATEWAY_TOKEN,
  });
}

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};

async function main() {
  const app = await createNodeApp();
  const publicDir = join(root, "public");
  const port = Number(process.env.PORT ?? 8787);
  createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    const asset = normalize(join(publicDir, decodeURIComponent(url.pathname)));
    if (asset.startsWith(publicDir) && existsSync(asset) && statSync(asset).isFile()) {
      res.setHeader("content-type", TYPES[extname(asset)] ?? "application/octet-stream");
      createReadStream(asset).pipe(res);
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(key, value);
      else if (Array.isArray(value)) headers.set(key, value.join(", "));
    }
    const request = new Request(url, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
    });
    const response = await app.fetch(request);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.end(Buffer.from(await response.arrayBuffer()));
  }).listen(port);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
