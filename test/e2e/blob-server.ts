import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { presignUrl } from "@vercel/blob";
import { closeLocalServer, listen } from "./safety";

export interface LocalBlobConfig {
  api: string;
  storeId: string;
  token: string;
}

const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const maxBytes = 5 * 1024 * 1024;
const assetPath = /^workspace-assets\/[\da-f-]{36}\/[\da-f-]{36}\/[^/%\\?#\x00-\x1f]+$/i;

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > limit) throw new Error("fixture_blob_body_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

export async function startBlobServer() {
  const store = `pilot${randomBytes(8).toString("hex")}`;
  const storeId = `store_${store}`;
  const token = `vercel_blob_rw_${store}_${randomBytes(24).toString("hex")}`;
  const signingKey = randomBytes(32).toString("base64url");
  // The browser intercepts exactly this fixture origin and never connects to it.
  const origin = `https://${store}.private.blob.vercel-storage.com`;
  const objects = new Map<string, {
    bytes: Buffer;
    contentType: string;
    previews: Map<string, number>;
  }>();
  let stopping: Promise<void> | undefined;
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: object = {}) => {
      if (res.destroyed || stopping) return;
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.headers.authorization !== `Bearer ${token}`) return reply(403);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "PUT" && url.pathname === "/") {
        const pathname = url.searchParams.get("pathname") ?? "";
        const type = req.headers["x-content-type"];
        if (!assetPath.test(pathname) || req.headers["x-vercel-blob-access"] !== "private" ||
            typeof type !== "string" || !imageTypes.has(type)) return reply(400);
        if (objects.has(pathname)) return reply(409);
        const bytes = await readBody(req, maxBytes);
        if (stopping || res.destroyed) return;
        if (!bytes.length) return reply(400);
        // Another request can commit this path while the body is still arriving.
        if (objects.has(pathname)) return reply(409);
        objects.set(pathname, { bytes, contentType: type, previews: new Map() });
        const objectUrl = `${origin}/${pathname.split("/").map(encodeURIComponent).join("/")}`;
        return reply(200, { pathname, url: objectUrl, contentType: type });
      }
      if (req.method === "POST" && url.pathname === "/signed-token") {
        const { pathname, validUntil, operations } = JSON.parse((await readBody(req, 4096)).toString("utf8"));
        const object = objects.get(pathname);
        const now = Date.now();
        if (!object || !Number.isSafeInteger(validUntil) || validUntil <= now || validUntil > now + 60_000 ||
            !Array.isArray(operations) || operations.length !== 1 || operations[0] !== "get") return reply(400);
        // The installed SDK decodes delegation JSON with atob, which returns
        // bytes as a string. JSON escapes preserve Unicode filenames there.
        const scope = JSON.stringify({ storeId, pathname, operations, validUntil })
          .replace(/[\u0080-\uffff]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
        const delegation = Buffer.from(scope).toString("base64url");
        const material = { delegationToken: `${delegation}.fixture`, clientSigningToken: signingKey, validUntil };
        const { presignedUrl } = await presignUrl(material, { access: "private", operation: "get", pathname, validUntil });
        if (stopping || res.destroyed) return;
        for (const [preview, expiry] of object.previews) if (expiry <= now) object.previews.delete(preview);
        object.previews.set(presignedUrl, validUntil);
        return reply(200, material);
      }
      if (req.method === "POST" && url.pathname === "/delete") {
        const { urls } = JSON.parse((await readBody(req, 4096)).toString("utf8"));
        if (!Array.isArray(urls) || !urls.every(path => typeof path === "string" && assetPath.test(path))) return reply(400);
        for (const path of urls) objects.delete(path);
        return reply(200);
      }
      return reply(404);
    } catch {
      reply(400);
    }
  });

  const api = await listen(server);
  const config: LocalBlobConfig = { api, storeId, token };
  return {
    config,
    origin,
    preview(url: URL) {
      if (stopping || url.origin !== origin) return null;
      try {
        const object = objects.get(decodeURIComponent(url.pathname.slice(1)));
        if (!object || (object.previews.get(url.href) ?? 0) <= Date.now()) return null;
        return { body: object.bytes, contentType: object.contentType };
      } catch {
        return null;
      }
    },
    stop: () => stopping ??= closeLocalServer(server).finally(() => objects.clear()),
  };
}
