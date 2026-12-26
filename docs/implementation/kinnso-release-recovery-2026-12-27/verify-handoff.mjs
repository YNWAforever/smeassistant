// Local verification only. No DB, network, checkout, config or application changes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { strict as assert } from "node:assert";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const base = "5a1e247b23377e79aa3624bbd4d8cfc166b98d21";
const handoff = "codex/kinnso-release-recovery-20261227";
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const digest = data => createHash("sha256").update(data).digest("hex");
const patch = resolve(here, "REL-00.patch");
assert.equal(digest(readFileSync(patch)), "7b706143101d5cac6e17bb93436e5980d53aee67ed713ae3310a086bf34664e1", "Patch changed. Use the reviewed LF artifact.");
const conf = JSON.parse(readFileSync(resolve(root, "vercel.json"), "utf8"));
assert.equal(conf.git?.deploymentEnabled?.[handoff], false, "Missing handoff branch preview exclusion");
const dir = resolve(root, "neon/migrations");
const names = readdirSync(dir).filter(n => n.endsWith(".sql")).sort();
assert.equal(names.length, 32, "This recovery is scoped to 0032. Reassess the current source.");
const manifest = names.map((name, n) => {
  assert.equal(Number(name.slice(0, 4)), n + 1);
  return [n + 1, name, digest(readFileSync(resolve(dir, name)))].join(" ");
}).join("\n") + "\n";
assert.equal(digest(manifest), "311da3e69bc50b0b9ef8ea11af424c7164254b03d4355cb1eb95bf912f6c5e74", "Release manifest changed. Check LF and the source commit.");
assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "", "Start with a clean isolated checkout");
const head = git("rev-parse", "HEAD");
const parent = git("rev-parse", "HEAD^");
assert.equal(parent, base, "Expected the single handoff commit on the reviewed base. For a shallow checkout obtain parent history first.");
const changes = git("diff", "--name-only", base, head).split("\n");
assert(changes.every(name => name === "vercel.json" || name.startsWith("docs/implementation/" + basename(here) + "/")), "Unexpected application diff");
const previous = JSON.parse(git("show", base + ":vercel.json"));
previous.git.deploymentEnabled[handoff] = false;
assert.deepEqual(conf, previous, "Unexpected runtime configuration changes");
git("apply", "--check", "--whitespace=error-all", patch);
console.log("PASS local inputs only. 32 migrations and REL-00 patch verified. No change applied.");
