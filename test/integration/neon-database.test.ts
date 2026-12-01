import { describe, expect, it, vi } from "vitest";
import { assertOwnedPostgresContainer, assertOwnedPostgresFixture, startNeonDatabaseFixture } from "./neon-database";

const runDocker = vi.hoisted(() => vi.fn<(command: string, args: string[]) => string>());
vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  execFileSync: runDocker,
}));

const ownedFixture = {
  databaseUrl: "postgresql://postgres:postgres@127.0.0.1:54321/sme_neon_it_abc",
  databaseName: "sme_neon_it_abc",
  containerLabels: {
    "com.sme-scanner.integration": "neon-postgres",
    "com.sme-scanner.integration.database": "sme_neon_it_abc",
  },
  nodeEnv: "test",
};

describe("assertOwnedPostgresFixture", () => {
  it("accepts an owned, explicitly named loopback test database", () => {
    expect(() => assertOwnedPostgresFixture(ownedFixture)).not.toThrow();
  });

  it.each([
    ["non-test environment", { nodeEnv: "production" }],
    ["non-loopback host", { databaseUrl: "postgresql://postgres:postgres@db.example/sme_neon_it_abc" }],
    ["default database", { databaseUrl: "postgresql://postgres:postgres@127.0.0.1:54321/postgres", databaseName: "postgres" }],
    ["mismatched database identity", { databaseName: "sme_neon_it_other" }],
    ["missing ownership label", { containerLabels: {} }],
  ])("rejects %s", (_name, changes) => {
    expect(() => assertOwnedPostgresFixture({ ...ownedFixture, ...changes })).toThrow(
      "unsafe_postgres_fixture",
    );
  });
});

describe("assertOwnedPostgresContainer", () => {
  const expectedContainerId = "0123456789abcdef";

  it("accepts the exact started container with matching live labels", () => {
    expect(() => assertOwnedPostgresContainer(expectedContainerId, {
      id: expectedContainerId,
      labels: ownedFixture.containerLabels,
    }, ownedFixture)).not.toThrow();
  });

  it.each([
    ["a replacement container", { id: "fedcba9876543210", labels: ownedFixture.containerLabels }],
    ["missing live labels", { id: expectedContainerId, labels: {} }],
    ["mismatched database label", {
      id: expectedContainerId,
      labels: {
        ...ownedFixture.containerLabels,
        "com.sme-scanner.integration.database": "sme_neon_it_other",
      },
    }],
  ])("refuses cleanup of %s", (_name, actualContainer) => {
    expect(() => assertOwnedPostgresContainer(expectedContainerId, actualContainer, ownedFixture)).toThrow(
      "unsafe_postgres_container",
    );
  });
});

it.each(["owned", "different launch", "no result", "multiple results"] as const)(
  "recovers a lost Docker run receipt only for its own launch (%s)", async outcome => {
    const timeout = Object.assign(new Error("Docker timed out"), { code: "ETIMEDOUT" });
    const id = "a".repeat(64);
    const target = ["--context", "local-tls"];
    const launchLabel = "com.sme-scanner.integration.launch";
    let labels: Record<string, string> = {};
    runDocker.mockImplementation((_command, args) => {
      expect(args.slice(0, target.length)).toEqual(target);
      switch (args[target.length]) {
        case "run":
          labels = Object.fromEntries(args.flatMap((arg, i) => arg === "--label" ? [args[i + 1].split("=")] : []));
          throw timeout;
        case "ps":
          expect(labels[launchLabel]).toMatch(/^[a-f0-9-]{36}$/);
          expect(args.slice(target.length + 1)).toEqual(["-aq", "--no-trunc", "--filter", `label=${launchLabel}=${labels[launchLabel]}`]);
          if (outcome === "no result") return "";
          if (outcome === "multiple results") return `${id}\n${"b".repeat(64)}`;
          return id;
        case "inspect":
          return JSON.stringify([{ Id: id, Config: { Labels: { ...labels, [launchLabel]: outcome === "owned" ? labels[launchLabel] : "other" } } }]);
        case "rm": return id;
        default: throw new Error("Unexpected Docker command");
      }
    });
    try {
      const result = startNeonDatabaseFixture("test", { dockerArgs: target });
      if (outcome === "owned") {
        await expect(result).rejects.toBe(timeout);
        expect(runDocker.mock.lastCall).toEqual(["docker", [...target, "rm", "-f", "--volumes", id], expect.anything()]);
      } else {
        await expect(result).rejects.toMatchObject({ name: "PostgresFixtureCleanupError", errors: [timeout, expect.any(Error)] });
        expect(runDocker.mock.calls.some(([, args]) => args.includes("rm"))).toBe(false);
      }
    } finally {
      runDocker.mockReset();
    }
  },
);

it.each([
  { removalSucceeds: true, dockerArgs: [] },
  { removalSucceeds: true, dockerArgs: ["--host", "unix:///var/run/docker.sock"] },
  { removalSucceeds: false, dockerArgs: ["--context", "local-tls"] },
])("uses the selected Docker target for startup and rollback ($dockerArgs)", async ({ removalSucceeds, dockerArgs }) => {
  const startupError = new Error("database startup interrupted");
  const cleanupError = new Error("Docker removal failed");
  const abort = new AbortController();
  const containerId = "a".repeat(64);
  let labels: Record<string, string> = {};
  runDocker.mockImplementation((_command, args) => {
    switch (args[dockerArgs.length]) {
      case "run":
        labels = Object.fromEntries(args.flatMap((arg, index) => arg === "--label" ? [args[index + 1].split("=")] : []));
        return containerId;
      case "exec":
        abort.abort(startupError);
        return "ready";
      case "inspect":
        return JSON.stringify([{ Id: containerId, Config: { Labels: labels } }]);
      case "rm":
        if (!removalSucceeds) throw cleanupError;
        return containerId;
      default:
        throw new Error(`Unexpected Docker command ${args[dockerArgs.length]}`);
    }
  });
  try {
    const failure = await startNeonDatabaseFixture("test", { signal: abort.signal, dockerArgs }).catch((error: unknown) => error);
    expect(runDocker.mock.calls.map(([, args]) => args[dockerArgs.length])).toEqual(["run", "exec", "inspect", "rm"]);
    expect(runDocker.mock.calls.map(([, args]) => args.slice(0, dockerArgs.length))).toEqual(Array(4).fill(dockerArgs));
    expect(runDocker.mock.lastCall).toEqual(["docker", [...dockerArgs, "rm", "-f", "--volumes", containerId], expect.anything()]);
    if (removalSucceeds) expect(failure).toBe(startupError);
    else expect(failure).toMatchObject({
      name: "PostgresFixtureCleanupError", errors: [startupError, cleanupError],
      containerName: expect.stringMatching(/^sme-neon-it-db-[0-9a-f]{12}$/), containerId,
    });
  } finally {
    runDocker.mockReset();
  }
});
