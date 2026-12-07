import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CheckError, checkDeal, publicConfig, type CheckRequest } from "./analyze.ts";
import { loadEnvFile } from "./env.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(root, "public");

loadEnvFile(path.join(root, ".env"));

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > 32_000) throw new CheckError("That request is too large.", 413);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function contentType(file: string): string {
  if (file.endsWith(".html")) return "text/html; charset=utf-8";
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (file.endsWith(".svg")) return "image/svg+xml";
  if (file.endsWith(".png")) return "image/png";
  return "application/octet-stream";
}

function staticFile(pathname: string): { body: Buffer; type: string } | null {
  const requested = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (requested.includes("\0")) return null;
  const full = path.resolve(publicDir, requested);
  if (full !== publicDir && !full.startsWith(publicDir + path.sep)) return null;
  if (!existsSync(full) || !statSync(full).isFile()) return null;
  return { body: readFileSync(full), type: contentType(full) };
}

export function createApp() {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, publicConfig());
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/check") {
        const raw = await readBody(req);
        let body: CheckRequest = {};
        if (raw.trim()) {
          try {
            body = JSON.parse(raw) as CheckRequest;
          } catch {
            throw new CheckError("The request was not valid JSON.");
          }
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new CheckError("The request was not a JSON object.");
        }
        sendJson(res, 200, await checkDeal(body));
        return;
      }
      if (req.method === "GET" || req.method === "HEAD") {
        const file = staticFile(url.pathname);
        if (file) {
          res.writeHead(200, {
            "content-type": file.type,
            "content-length": file.body.length,
            "x-content-type-options": "nosniff",
            "cache-control": "no-cache",
          });
          res.end(req.method === "HEAD" ? undefined : file.body);
          return;
        }
      }
      sendJson(res, 404, { error: "Not found." });
    } catch (error) {
      const status = error instanceof CheckError ? error.statusCode : 500;
      const message = status === 500 ? "Something went wrong while checking that deal." : errorMessage(error);
      if (status === 500) console.error(error);
      sendJson(res, status, { error: message });
    }
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Something went wrong.";
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || "127.0.0.1";
  const server = createApp();
  server.listen(port, host, () => {
    let mode = "demo";
    try {
      const config = publicConfig();
      mode = config.mode === "live" ? `live · ${config.model}` : "demo";
    } catch (error) {
      console.error(errorMessage(error));
      process.exit(1);
    }
    console.log(`Deal Verifier is running at http://${host}:${port} (${mode})`);
  });
}
