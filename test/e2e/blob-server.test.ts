import { once } from "node:events";
import { request, type ClientRequest, type IncomingMessage } from "node:http";
import { presignUrl } from "@vercel/blob";
import { randomUUID } from "node:crypto";
import { finished } from "node:stream/promises";
import { expect, it } from "vitest";
import { startBlobServer } from "./blob-server";

it("preserves the first completed photo when two upload bodies overlap", async () => {
  const blob = await startBlobServer();
  const pathname = `workspace-assets/${randomUUID()}/${randomUUID()}/practice.jpg`;
  const url = new URL(blob.config.api);
  url.searchParams.set("pathname", pathname);
  const requests: ClientRequest[] = [];
  const signal = AbortSignal.timeout(5_000);
  const beginUpload = async () => {
    const upload = request(url, {
      method: "PUT", signal,
      headers: {
        authorization: `Bearer ${blob.config.token}`,
        "content-length": "3",
        expect: "100-continue",
        "x-content-type": "image/jpeg",
        "x-vercel-blob-access": "private",
      },
    });
    requests.push(upload);
    const response = once(upload, "response");
    void response.catch(() => undefined);
    const accepted = once(upload, "continue");
    upload.flushHeaders();
    await accepted;
    return async (bytes: Buffer) => {
      upload.end(bytes);
      const [result] = await response as [IncomingMessage];
      result.resume();
      await finished(result);
      return result.statusCode;
    };
  };
  try {
    const finishFirst = await beginUpload();
    const finishSecond = await beginUpload();
    const original = Buffer.from([0xff, 0xd8, 0x01]);
    expect(await finishFirst(original)).toBe(200);
    expect(await finishSecond(Buffer.from([0xff, 0xd8, 0x02]))).toBe(409);

    const validUntil = Date.now() + 30_000;
    const signed = await fetch(`${blob.config.api}/signed-token`, {
      method: "POST", signal, headers: { authorization: `Bearer ${blob.config.token}` },
      body: JSON.stringify({ pathname, validUntil, operations: ["get"] }),
    });
    expect(signed.status).toBe(200);
    const { presignedUrl } = await presignUrl(await signed.json(), { access: "private", operation: "get", pathname, validUntil });
    expect(blob.preview(new URL(presignedUrl))?.body).toEqual(original);
  } finally {
    for (const upload of requests) upload.destroy();
    await blob.stop();
  }
}, 10_000);

it("releases an accepted partial upload when the local photo store stops", async () => {
  const blob = await startBlobServer();
  const url = new URL(blob.config.api);
  url.searchParams.set("pathname", `workspace-assets/${randomUUID()}/${randomUUID()}/practice.jpg`);
  const upload = request(url, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${blob.config.token}`,
      "content-length": "16",
      expect: "100-continue",
      "x-content-type": "image/jpeg",
      "x-vercel-blob-access": "private",
    },
  });
  const deadline = AbortSignal.timeout(5_000);
  const disconnected = once(upload, "close", { signal: deadline }).catch(error => {
    // Node can report a socket reset immediately before the close event.
    if (error.code !== "ECONNRESET") throw error;
  });
  void disconnected.catch(() => undefined);
  try {
    const accepted = once(upload, "continue", { signal: deadline });
    upload.flushHeaders();
    await accepted;
    upload.write(Buffer.from([0xff, 0xd8]));
    expect(upload.writableEnded).toBe(false);
    const stop = blob.stop();
    expect(blob.stop()).toBe(stop);
    await disconnected;
    await expect(stop).resolves.toBeUndefined();
    await expect.poll(() => upload.closed).toBe(true);
    await expect(fetch(blob.config.api, { signal: deadline })).rejects.toThrow("fetch failed");
  } finally {
    upload.destroy();
    await blob.stop();
  }
}, 10_000);
