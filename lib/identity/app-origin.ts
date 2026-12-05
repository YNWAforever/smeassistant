/** Render can pass the server's listen address to a route instead of the browser origin. */
export function authAppOrigin(request: Request): string {
  const configured = process.env.APP_ORIGIN?.trim();
  if (!configured) return new URL(request.url).origin;
  const url = new URL(configured);
  if (!["https:", "http:"].includes(url.protocol) || url.href !== `${url.origin}/`) {
    throw new Error("invalid_app_origin");
  }
  return url.origin;
}
