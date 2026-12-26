// Client secret boundary sweep (CLAUDE.md 禮6, Appendix B `test:secret-boundary`).
//
// Ported from upstream's scripts/assert-merchant-search-secret-boundary.mjs and
// widened for this app: every server-only secret is set to a unique sentinel,
// the production bundle is built, and every artifact a browser can fetch
// (client chunks, rendered HTML/RSC) is scanned for the sentinels and for the
// env-var names themselves. A hit names the offending artifact and secret.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { createSentinels } from "./secret-boundary-sentinels.mjs";

const root = resolve(import.meta.dirname, "..");
const uuid = () => crypto.randomUUID();
const sentinels = createSentinels(uuid);

// Explicit local opt-in for shared dependency junctions; CI keeps Turbopack.
const buildArgs = ["pnpm", "exec", "next", "build"];
if (process.env.SME_TEST_WEBPACK === "1") buildArgs.push("--webpack");
execFileSync("corepack", buildArgs, {
  cwd: root,
  env: { ...process.env, ...sentinels },
  stdio: "inherit",
  shell: process.platform === "win32",
});

const publicExtensions = new Set([".css", ".html", ".js", ".json", ".map", ".rsc", ".txt"]);
const roots = [resolve(root, ".next/static"), resolve(root, ".next/server/app"), resolve(root, ".next/server/pages")];

function publicArtifacts(path, includeJavaScript) {
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory()) return publicArtifacts(child, includeJavaScript);
    const extension = extname(entry.name);
    if (!publicExtensions.has(extension)) return [];
    if (!includeJavaScript && [".js", ".map", ".json"].includes(extension)) return [];
    return [child];
  });
}

const files = [
  ...publicArtifacts(roots[0], true),
  ...publicArtifacts(roots[1], false),
  ...publicArtifacts(roots[2], false),
];

if (!files.length) throw new Error("No client/static or rendered public artifacts were found");

const forbidden = [
  { label: "DATABASE_URL password", pattern: new URL(sentinels.DATABASE_URL).password },
  { label: "DATABASE_URL_UNPOOLED password", pattern: new URL(sentinels.DATABASE_URL_UNPOOLED).password },
  ...Object.entries(sentinels).flatMap(([name, value]) => [
    { label: `${name} value`, pattern: value },
    { label: `${name} env name`, pattern: name },
  ]),
  { label: "legacy server key name", pattern: "SERPAPI_KEY" },
  { label: "provider URL with API key", pattern: /https:\/\/serpapi\.com\/search\.json\?[^\s"']*api_key=/i },
  { label: "raw merchant-search server error", pattern: /(?:stack(?:trace)?|Error:)[^\n]{0,200}(?:serpapi|merchant[_ -]search)/i },
];

const leaks = [];
for (const file of files) {
  const contents = readFileSync(file, "utf8");
  for (const item of forbidden) {
    const found = typeof item.pattern === "string" ? contents.includes(item.pattern) : item.pattern.test(contents);
    if (found) leaks.push(`${relative(root, file)}: ${item.label}`);
  }
}

if (leaks.length) {
  throw new Error(`Client secret boundary failed:\n${leaks.join("\n")}`);
}

console.log(`Secret boundary passed across ${files.length} public artifacts.`);
