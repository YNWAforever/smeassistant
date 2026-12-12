import { NextResponse } from "next/server";

/** Shared HTTP helpers for the OAuth and discovery routes. Wide-open CORS, no credentials: some browser-based MCP clients need it. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
} as const;

export const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404 });

export function preflight(): Response {
  return new Response(null, { status: 204, headers: { ...CORS, "access-control-max-age": "86400" } });
}

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return NextResponse.json(body, { status, headers: { ...CORS, ...extra } });
}

export const noStore = { "cache-control": "no-store" } as const;
