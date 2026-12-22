import { describe, expect, it } from "vitest";
import {
  addTransportScan,
  catalogProblems,
  dependencyTransports,
  rawTables,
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

describe("the checks of the transport tables", () => {
  it("refuse a dependency row with an unknown transport, and a package that is its own dependency", () => {
    const source = (rawTables.sources[0] as Source).id;
    const pkg = (rawTables.packages[0] as { name: string }).name;
    const bad = { package: pkg, version: "1", dependency: pkg, dependencyVersion: "1", transport: "pigeon", source };
    const problems = catalogProblems({ ...rawTables, dependencyTransports: [bad] });
    expect(problems).toEqual([
      `dependencyTransports ${pkg} ${pkg} names pigeon, and that row is not in the catalog.`,
      `dependencyTransports ${pkg} ${pkg}: a package is not its own dependency.`,
    ]);
  });

  it("refuse a global that shows two transports", () => {
    const problems = catalogProblems({ ...rawTables, transportGlobals: [...rawTables.transportGlobals, { transport: "xhr", global: "fetch" }] });
    expect(problems).toContain("transportGlobals: the global fetch shows more than one transport.");
  });

  it("refuse a row whose global does not show its transport", () => {
    const source = (rawTables.sources[0] as Source).id;
    const pkg = (rawTables.packages[0] as { name: string }).name;
    const bad = { package: pkg, version: "1", transport: "xhr", global: "fetch", use: "call", file: "a.js", line: 1, count: 1, source };
    const problems = catalogProblems({ ...rawTables, packageTransports: [bad] });
    expect(problems).toContain(`packageTransports ${pkg} a.js: transportGlobals does not give the global fetch to the transport xhr.`);
  });
});
