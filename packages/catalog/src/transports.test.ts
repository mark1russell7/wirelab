import { describe, expect, it } from "vitest";
import {
  addTransportScan,
  catalogProblems,
  commandFailure,
  dependencyTransports,
  missingProofs,
  rawTables,
  readInParts,
  registryDependencies,
  transportUses,
  type DependencyTransport,
  type PackageTransport,
  type Source,
  type TransportGlobal,
} from "./index.ts";

const GLOBALS: readonly TransportGlobal[] = [
  { transport: "websocket", global: "WebSocket" },
  { transport: "fetch", global: "fetch" },
];

const blob = (sha: string, globals: unknown[], ok = true): unknown => ({ kind: "blob", key: `${sha}:js:facts/5`, facts: { ok, facts: { globals } } });
const file = (repo: string, path: string, sha: string, test = false): unknown => ({ kind: "file", repo, path, blob: sha, bytes: 10, test });

/** The shape of the output of `codeatlas facts --files published` for the published files of partysocket 1.1.4. */
const RECORDS: readonly unknown[] = [
  { kind: "repo", repo: "p1", commit: "c", counts: {} },
  file("p1", "dist/ws.js", "aaa"),
  file("p1", "dist/index.js", "bbb"),
  file("p1", "dist/ws.test.js", "aaa", true),
  file("p2", "dist/other.js", "aaa"),
  blob("aaa", [
    { name: "WebSocket", use: "typeof", line: 367, count: 1 },
    { name: "WebSocket", use: "read", line: 386, count: 2 },
    { name: "console", use: "read", line: 9, count: 4 },
  ]),
  blob("bbb", [{ name: "fetch", use: "read", line: 148, count: 1 }]),
  blob("ccc", [{ name: "fetch", use: "call", line: 1, count: 1 }], false),
];

describe("transportUses", () => {
  it("gives one row for each transport global of each published file, and skips the test files and other repositories", () => {
    const rows = transportUses(RECORDS, [{ repo: "p1", package: "partysocket", version: "1.1.4" }], GLOBALS, "scan");
    expect(rows).toEqual([
      { package: "partysocket", version: "1.1.4", transport: "fetch", global: "fetch", use: "read", file: "dist/index.js", line: 148, count: 1, source: "scan" },
      { package: "partysocket", version: "1.1.4", transport: "websocket", global: "WebSocket", use: "read", file: "dist/ws.js", line: 386, count: 2, source: "scan" },
      { package: "partysocket", version: "1.1.4", transport: "websocket", global: "WebSocket", use: "typeof", file: "dist/ws.js", line: 367, count: 1, source: "scan" },
    ]);
  });

  it("gives no row for a blob whose parse failed", () => {
    const rows = transportUses([file("p1", "x.js", "ccc"), blob("ccc", [{ name: "fetch", use: "call", line: 1, count: 1 }], false)], [{ repo: "p1", package: "a", version: "1" }], GLOBALS, "scan");
    expect(rows).toEqual([]);
  });
});

describe("registryDependencies", () => {
  it("gives the ranges, the tags and the aliases of the registry, and no type package", () => {
    const dependencies = { "@anycable/core": "^1.1.0", ws: "", next: "latest", old: "npm:@scope/new@^2.0.0", "@types/ws": "^8.0.0" };
    expect(registryDependencies({ dependencies })).toEqual({
      registry: [
        { name: "@anycable/core", range: "^1.1.0" },
        { name: "ws", range: "*" },
        { name: "next", range: "latest" },
        { name: "old", range: "npm:@scope/new@^2.0.0" },
      ],
      other: [],
    });
  });

  it("does not get a dependency from a URL, a folder, a git repository or a bad name", () => {
    const dependencies = { a: "https://example.org/a.tgz", b: "file:../b", c: "git+ssh://git@example.org/c.git", d: "owner/d", "--e": "1", f: 1 };
    expect(registryDependencies({ dependencies })).toEqual({ registry: [], other: ["a", "b", "c", "d", "--e", "f"] });
  });

  it("gives nothing for a manifest with no dependencies", () => {
    expect(registryDependencies({ name: "a" })).toEqual({ registry: [], other: [] });
    expect(registryDependencies(null)).toEqual({ registry: [], other: [] });
  });
});

describe("dependencyTransports", () => {
  const core = { repo: "p1", package: "@anycable/core", version: "1.1.0" };

  it("gives each transport of a dependency one time, to each package that needs the dependency", () => {
    const scanned = [
      { package: "b", version: "2.0.0", dependency: "@anycable/core", unpacked: core },
      { package: "@anycable/web", version: "1.0.0", dependency: "@anycable/core", unpacked: core },
      { package: "b", version: "2.0.0", dependency: "none", unpacked: { repo: "p9", package: "none", version: "1.0.0" } },
    ];
    const row = (pkg: string, version: string, transport: string): DependencyTransport => ({ package: pkg, version, dependency: "@anycable/core", dependencyVersion: "1.1.0", transport, source: "scan" });
    expect(dependencyTransports(RECORDS, scanned, GLOBALS, "scan")).toEqual([
      row("@anycable/web", "1.0.0", "fetch"),
      row("@anycable/web", "1.0.0", "websocket"),
      row("b", "2.0.0", "fetch"),
      row("b", "2.0.0", "websocket"),
    ]);
  });

  it("keeps two versions of one dependency apart", () => {
    const older = { repo: "p3", package: "@anycable/core", version: "0.9.0" };
    const scanned = [
      { package: "a", version: "1", dependency: "@anycable/core", unpacked: core },
      { package: "b", version: "1", dependency: "@anycable/core", unpacked: older },
    ];
    expect(new Set(dependencyTransports(RECORDS, scanned, GLOBALS, "scan").map((one) => one.package))).toEqual(new Set(["a"]));
  });
});

describe("missingProofs", () => {
  const own: PackageTransport = { package: "a", version: "1", transport: "fetch", global: "fetch", use: "call", file: "a.js", line: 1, count: 1, source: "scan" };
  const other: DependencyTransport = { package: "b", version: "1", dependency: "a", dependencyVersion: "1", transport: "fetch", source: "scan" };

  it("gives the proofs with no row, and does not take a row of a dependency for a row of the package", () => {
    const direct = { package: "a", transport: "fetch" };
    const through = { package: "b", transport: "fetch", dependency: "a" };
    expect(missingProofs([direct, through], [own], [other])).toEqual([]);
    expect(missingProofs([direct, through], [], [])).toEqual([direct, through]);
    expect(missingProofs([{ package: "b", transport: "fetch" }, { ...direct, transport: "xhr" }], [own], [other])).toEqual([{ package: "b", transport: "fetch" }, { package: "a", transport: "xhr" }]);
  });
});

describe("addTransportScan", () => {
  const OLD: Source = { id: "old", at: "2026-11-20T00:00:00Z", what: "An old scan." };
  const NEW: Source = { id: "new", at: "2026-11-24T00:00:00Z", what: "A new scan." };
  const row = (pkg: string, source: string): PackageTransport => ({ package: pkg, version: "1", transport: "fetch", global: "fetch", use: "call", file: "a.js", line: 1, count: 1, source });
  const through = (pkg: string, source: string): DependencyTransport => ({ package: pkg, version: "1", dependency: "d", dependencyVersion: "2", transport: "fetch", source });

  it("replaces the rows of the scanned packages and keeps the other rows", () => {
    const old = { sources: [OLD], packageTransports: [row("a", "old"), row("b", "old")], dependencyTransports: [] };
    const tables = addTransportScan(old, NEW, { packages: ["a"], rows: [row("a", "new")], dependents: ["a"], dependencyRows: [] });
    expect(tables.sources).toEqual([OLD, NEW]);
    expect(tables.packageTransports).toEqual([row("b", "old"), row("a", "new")]);
  });

  it("keeps the old dependency rows of a package whose dependencies the scan could not read", () => {
    const old = { sources: [OLD], packageTransports: [], dependencyTransports: [through("a", "old"), through("b", "old")] };
    const tables = addTransportScan(old, NEW, { packages: ["a", "b"], rows: [], dependents: ["a"], dependencyRows: [through("a", "new")] });
    expect(tables.dependencyTransports).toEqual([through("b", "old"), through("a", "new")]);
  });

  it("throws for a dependency row of a package whose dependencies the scan could not read", () => {
    const empty = { sources: [], packageTransports: [], dependencyTransports: [] };
    expect(() => addTransportScan(empty, NEW, { packages: ["b"], rows: [], dependents: [], dependencyRows: [through("b", "new")] })).toThrow(/not a row of the scan new/);
  });

  it("throws for a source id that the tables already have", () => {
    expect(() => addTransportScan({ sources: [OLD], packageTransports: [], dependencyTransports: [] }, OLD, { packages: [], rows: [], dependents: [], dependencyRows: [] })).toThrow(/already has the source old/);
  });

  it("throws for a row of a package that the scan did not read", () => {
    const empty = { sources: [], packageTransports: [], dependencyTransports: [] };
    expect(() => addTransportScan(empty, NEW, { packages: ["a"], rows: [row("b", "new")], dependents: [], dependencyRows: [] })).toThrow(/not a row of the scan new/);
  });
});

describe("readInParts", () => {
  /** This function reads the items in parts. The read of a part with an item of `bad` fails, as an abort of codeatlas does. */
  async function readAll(items: readonly number[], size: number, bad: ReadonlySet<number>): Promise<{ read: number[]; failed: number[]; parts: number[][] }> {
    const read: number[] = [];
    const parts: number[][] = [];
    const failures = await readInParts(items, size, async (part) => {
      await Promise.resolve();
      parts.push([...part]);
      if (part.some((one) => bad.has(one))) throw new Error(`abort in ${part.join(",")}`);
      read.push(...part);
    });
    return { read, failed: failures.map((one) => one.item), parts };
  }

  it("divides a part that fails until the bad item is alone", async () => {
    const { read, failed, parts } = await readAll([1, 2, 3, 4, 5, 6], 4, new Set([3]));
    expect(parts).toEqual([[1, 2, 3, 4], [1, 2], [3, 4], [3], [4], [5, 6]]);
    expect(read).toEqual([1, 2, 4, 5, 6]);
    expect(failed).toEqual([3]);
  });

  it("gives the error of the read of the item alone", async () => {
    const failures = await readInParts(["a", "b"], 2, (part) => Promise.reject(new Error(part.join("+"))));
    expect(failures.map(({ item, error }) => [item, (error as Error).message])).toEqual([["a", "a"], ["b", "b"]]);
  });

  it("reads each good item one time and in order, for each set of bad items among 6 and each size", async () => {
    const items = [1, 2, 3, 4, 5, 6];
    for (let size = 1; size <= 7; size += 1) {
      for (let mask = 0; mask < 2 ** items.length; mask += 1) {
        const bad = new Set(items.filter((_one, index) => (mask >> index) % 2 === 1));
        const { read, failed } = await readAll(items, size, bad);
        expect(read).toEqual(items.filter((one) => !bad.has(one)));
        expect(failed).toEqual(items.filter((one) => bad.has(one)));
      }
    }
  });

  it("refuses a size that is not a whole number of 1 or more", async () => {
    await expect(readInParts([1], 0, () => Promise.resolve())).rejects.toThrow("The size of a part is 0");
  });
});

describe("commandFailure", () => {
  it("names the signal and the line of a panic", () => {
    const stderr = "note: a line\nthread '<unnamed>' panicked at miette-7.6.0/src/handlers/graphical.rs:1159:36:\nfailed to initiate panic, error 5\n";
    expect(commandFailure({ signal: "SIGABRT", status: null, stderr })).toBe("the signal SIGABRT, thread '<unnamed>' panicked at miette-7.6.0/src/handlers/graphical.rs:1159:36:");
  });

  it("names the exit code and the last line, or only the end", () => {
    expect(commandFailure({ status: 2, stderr: "one\ntwo\n\n" })).toBe("the exit code 2, two");
    expect(commandFailure({ status: 1, stderr: "" })).toBe("the exit code 1");
    expect(commandFailure(new Error("no such file"))).toBe("no exit code");
    expect(commandFailure("text")).toBe("text");
  });
});

describe("the checks of the transport tables", () => {
  it("refuse a dependency row with an unknown transport, and a package that is its own dependency", () => {
    const source = (rawTables.sources[0] as Source).id;
    const pkg = (rawTables.packages[0] as { name: string }).name;
    const bad = { package: pkg, version: "1", dependency: pkg, dependencyVersion: "1", transport: "pigeon", source };
    const problems = (row: object): string[] => catalogProblems({ ...rawTables, dependencyTransports: [row] });
    expect(problems(bad)).toEqual(["dependencyTransports[0].transport names pigeon, and no row of transports has it."]);
    expect(problems({ ...bad, transport: "xhr" })).toEqual([`dependencyTransports ${pkg} ${pkg}: a package is not its own dependency.`]);
  });

  it("refuse a global that shows two transports", () => {
    const problems = catalogProblems({ ...rawTables, transportGlobals: [...rawTables.transportGlobals, { transport: "xhr", global: "fetch" }] });
    expect(problems).toEqual([`transportGlobals[${rawTables.transportGlobals.length}].global repeats fetch.`]);
  });

  it("refuse a row whose global does not show its transport", () => {
    const source = (rawTables.sources[0] as Source).id;
    const pkg = (rawTables.packages[0] as { name: string }).name;
    const bad = { package: pkg, version: "1", transport: "xhr", global: "fetch", use: "call", file: "a.js", line: 1, count: 1, source };
    const problems = catalogProblems({ ...rawTables, packageTransports: [bad] });
    expect(problems).toContain(`packageTransports ${pkg} a.js: transportGlobals does not give the global fetch to the transport xhr.`);
  });
});
