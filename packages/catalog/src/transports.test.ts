import { describe, expect, it } from "vitest";
import {
  addTransportScan,
  catalogProblems,
  commandFailure,
  dependencyGaps,
  dependencyTransports,
  missingProofs,
  rawTables,
  readDependencies,
  readInParts,
  registryDependencies,
  transportUses,
  TRANSPORT_PROOFS,
  type DependencyTransport,
  type PackageTransport,
  type ScannedPackage,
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

/** The manifests of a small registry: the dependencies of each package, by `name@version`. A range is an exact version. */
type Registry = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** This function gives the folder of a package of `registry`. The name of the folder is its id. */
const at = (id: string): ScannedPackage => ({ repo: id, package: id.slice(0, id.lastIndexOf("@")), version: id.slice(id.lastIndexOf("@") + 1) });

/** This function reads the graph of `roots` from `registry`, and records each manifest that the scan reads. */
async function graphOf(registry: Registry, roots: readonly string[]) {
  const read: string[] = [];
  const graph = await readDependencies(roots.map(at), {
    manifest: (one) => {
      read.push(one.repo);
      const dependencies = registry[one.repo];
      return dependencies === undefined ? Promise.reject(new Error("no manifest")) : Promise.resolve({ dependencies });
    },
    unpack: ({ name, range }) => {
      const id = range.startsWith("npm:") ? range.slice(4) : `${name}@${range}`;
      return id.startsWith("gone@") ? Promise.reject(new Error("404")) : Promise.resolve(at(id));
    },
  });
  return { graph, read, roots: roots.map(at) };
}

/** The records of codeatlas for folders that each have one file with `WebSocket`. */
const sockets = (...repos: string[]): unknown[] => [...repos.map((repo) => file(repo, "index.js", "ws")), blob("ws", [{ name: "WebSocket", use: "new", line: 1, count: 1 }])];

describe("readDependencies", () => {
  it("reads the dependencies of each dependency, and each package one time, also in a cycle", async () => {
    const { graph, read } = await graphOf({ "a@1": { b: "1", c: "1" }, "b@1": { c: "1" }, "c@1": { a: "1" } }, ["a@1", "b@1"]);
    expect(read).toEqual(["a@1", "b@1", "c@1"]);
    expect(graph.edges.map((edge) => `${edge.from} ${edge.name} ${edge.to}`)).toEqual(["a@1 b b@1", "a@1 c c@1", "b@1 c c@1", "c@1 a a@1"]);
    expect([graph.failures, graph.outside]).toEqual([[], []]);
  });

  it("records a dependency that it cannot get or read, and a dependency outside the registry, and reads the others", async () => {
    const { graph } = await graphOf({ "a@1": { gone: "1", git: "github:x/y", broken: "1", b: "1" }, "b@1": {} }, ["a@1"]);
    expect(graph.failures.map((one) => `${one.from.repo} ${one.name} ${(one.error as Error).message}`)).toEqual(["a@1 gone 404", "broken@1 null no manifest"]);
    expect(graph.outside.map((one) => `${one.from.repo} ${one.name}`)).toEqual(["a@1 git"]);
    expect([...graph.packages.keys()]).toEqual(["a@1", "broken@1", "b@1"]);
  });
});

describe("dependencyTransports", () => {
  /** The rows of a scan in a short form: the package, the dependency, the transport and the path. */
  async function rowsOf(registry: Registry, roots: readonly string[], records: readonly unknown[]): Promise<string[]> {
    const { graph, roots: scanned } = await graphOf(registry, roots);
    return dependencyTransports(records, graph, scanned, GLOBALS, "scan").map((row) => `${row.package} ${row.dependency}@${row.dependencyVersion} ${row.transport}: ${row.path}`);
  }

  it("gives a package the transport of its dependency, with the path", async () => {
    const { graph, roots } = await graphOf({ "@anycable/web@1.0.0": { "@anycable/core": "1.1.0" }, "@anycable/core@1.1.0": {} }, ["@anycable/web@1.0.0"]);
    expect(dependencyTransports(sockets("@anycable/core@1.1.0"), graph, roots, GLOBALS, "scan")).toEqual([
      { package: "@anycable/web", version: "1.0.0", dependency: "@anycable/core", dependencyVersion: "1.1.0", path: "@anycable/core", transport: "websocket", source: "scan" },
    ]);
  });

  it("gives the shortest path to a dependency of a dependency, for each package that reaches it", async () => {
    const registry = { "a@1": { b: "1" }, "b@1": { c: "1" }, "c@1": { d: "1" }, "d@1": {}, "e@1": { b: "1", c: "1" } };
    expect(await rowsOf(registry, ["a@1", "e@1"], sockets("d@1"))).toEqual(["a d@1 websocket: b > c > d", "e d@1 websocket: c > d"]);
  });

  it("takes the path that the manifest names first, for two paths of the same length", async () => {
    const registry = { "a@1": { z: "1", b: "1" }, "z@1": { d: "1" }, "b@1": { d: "1" }, "d@1": {} };
    expect(await rowsOf(registry, ["a@1"], sockets("d@1"))).toEqual(["a d@1 websocket: z > d"]);
  });

  it("keeps two versions of one dependency apart, and gives an alias the name of its package", async () => {
    const registry = { "a@1": { d: "1", b: "1" }, "b@1": { old: "npm:d@2" }, "d@1": {}, "d@2": {} };
    expect(await rowsOf(registry, ["a@1"], sockets("d@1", "d@2"))).toEqual(["a d@1 websocket: d", "a d@2 websocket: b > old"]);
  });

  it("gives no row for the package itself, for another version of it, or for a dependency with no transport", async () => {
    const registry = { "a@2": { b: "1" }, "b@1": { a: "1" }, "a@1": { c: "1" }, "c@1": { a: "2" } };
    expect(await rowsOf(registry, ["a@2"], sockets("a@2", "a@1"))).toEqual([]);
  });
});

describe("dependencyGaps", () => {
  it("gives the names that the scan could not read, to each package that reaches them", async () => {
    const registry = { "a@1": { b: "1" }, "b@1": { gone: "1", bad: "1" }, "bad@1": {}, "c@1": { b: "1" }, "d@1": { ok: "1" }, "ok@1": {} };
    const { graph, roots } = await graphOf(registry, ["a@1", "c@1", "d@1"]);
    expect(dependencyGaps(graph, roots, new Set(["bad@1"]))).toEqual(new Map([["a", new Set(["gone", "bad"])], ["c", new Set(["gone", "bad"])]]));
  });

  it("gives the name in the path for a manifest that the scan could not read, and the package itself for its own manifest", async () => {
    const { graph, roots } = await graphOf({ "a@1": { old: "npm:broken@2" } }, ["a@1", "b@1"]);
    expect(dependencyGaps(graph, roots, new Set())).toEqual(new Map([["a", new Set(["old"])], ["b", new Set(["b"])]]));
  });
});

describe("missingProofs", () => {
  const own: PackageTransport = { package: "a", version: "1", transport: "fetch", global: "fetch", use: "call", file: "a.js", line: 1, count: 1, source: "scan" };
  const other: DependencyTransport = { package: "b", version: "1", dependency: "a", dependencyVersion: "1", path: "a", transport: "fetch", source: "scan" };

  it("gives the proofs with no row, and does not take a row of a dependency for a row of the package", () => {
    const direct = { package: "a", transport: "fetch" };
    const through = { package: "b", transport: "fetch", dependency: "a" };
    expect(missingProofs([direct, through], [own], [other])).toEqual([]);
    expect(missingProofs([direct, through], [], [])).toEqual([direct, through]);
    expect(missingProofs([{ package: "b", transport: "fetch" }, { ...direct, transport: "xhr" }], [own], [other])).toEqual([{ package: "b", transport: "fetch" }, { package: "a", transport: "xhr" }]);
  });
});

describe("the tables of the catalog", () => {
  // The rows come from a scan of all packages. A scan that no longer follows an alias of the global object loses these rows.
  it("have the transports that a package reaches through an alias of the global object", () => {
    const aliases = TRANSPORT_PROOFS.filter((proof) => proof.dependency === undefined);
    expect(aliases.map((proof) => proof.package)).toEqual(expect.arrayContaining(["phoenix", "event-source-polyfill"]));
    expect(missingProofs(aliases, rawTables.packageTransports as readonly PackageTransport[], [])).toEqual([]);
  });

  // `@anycable/web` itself calls only `fetch`. Its socket is in `@anycable/core`.
  it("have the transports that a package reaches only through a dependency", () => {
    const through = TRANSPORT_PROOFS.filter((proof) => proof.dependency !== undefined);
    expect(through.map((proof) => proof.package)).toContain("@anycable/web");
    expect(missingProofs(through, [], rawTables.dependencyTransports as readonly DependencyTransport[])).toEqual([]);
  });
});

describe("addTransportScan", () => {
  const OLD: Source = { id: "old", at: "2026-11-20T00:00:00Z", what: "An old scan." };
  const NEW: Source = { id: "new", at: "2026-11-24T00:00:00Z", what: "A new scan." };
  const row = (pkg: string, source: string): PackageTransport => ({ package: pkg, version: "1", transport: "fetch", global: "fetch", use: "call", file: "a.js", line: 1, count: 1, source });
  const through = (pkg: string, source: string, path = "d"): DependencyTransport => ({ package: pkg, version: "1", dependency: path.split(" > ").at(-1) ?? "", dependencyVersion: "2", path, transport: "fetch", source });
  const NO_GAPS = new Map<string, ReadonlySet<string>>();

  it("replaces the rows of the scanned packages and keeps the other rows", () => {
    const old = { sources: [OLD], packageTransports: [row("a", "old"), row("b", "old")], dependencyTransports: [] };
    const tables = addTransportScan(old, NEW, { packages: ["a"], rows: [row("a", "new")], dependencyRows: [], gaps: NO_GAPS });
    expect(tables.sources).toEqual([OLD, NEW]);
    expect(tables.packageTransports).toEqual([row("b", "old"), row("a", "new")]);
  });

  it("replaces the old dependency rows, but keeps a row whose path goes through a gap of the scan", () => {
    const old = { sources: [OLD], packageTransports: [], dependencyTransports: [through("a", "old", "x"), through("a", "old", "gone > y"), through("a", "old", "gone > z"), through("b", "old", "x")] };
    const gaps = new Map([["a", new Set(["gone"])]]);
    const tables = addTransportScan(old, NEW, { packages: ["a"], rows: [], dependencyRows: [through("a", "new", "w > z")], gaps });
    // The new row of z has the same key as the old row, so the old row goes
    expect(tables.dependencyTransports).toEqual([through("a", "old", "gone > y"), through("b", "old", "x"), through("a", "new", "w > z")]);
  });

  it("keeps all old dependency rows of a package whose own manifest the scan could not read", () => {
    const old = { sources: [OLD], packageTransports: [], dependencyTransports: [through("a", "old", "x > y")] };
    expect(addTransportScan(old, NEW, { packages: ["a"], rows: [], dependencyRows: [], gaps: new Map([["a", new Set(["a"])]]) }).dependencyTransports).toEqual([through("a", "old", "x > y")]);
  });

  it("throws for a dependency row of a package that the scan did not read", () => {
    const empty = { sources: [], packageTransports: [], dependencyTransports: [] };
    expect(() => addTransportScan(empty, NEW, { packages: ["a"], rows: [], dependencyRows: [through("b", "new")], gaps: NO_GAPS })).toThrow(/not a row of the scan new/);
  });

  it("throws for a source id that the tables already have", () => {
    expect(() => addTransportScan({ sources: [OLD], packageTransports: [], dependencyTransports: [] }, OLD, { packages: [], rows: [], dependencyRows: [], gaps: NO_GAPS })).toThrow(/already has the source old/);
  });

  it("throws for a row of a package that the scan did not read", () => {
    const empty = { sources: [], packageTransports: [], dependencyTransports: [] };
    expect(() => addTransportScan(empty, NEW, { packages: ["a"], rows: [row("b", "new")], dependencyRows: [], gaps: NO_GAPS })).toThrow(/not a row of the scan new/);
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
    const bad = { package: pkg, version: "1", dependency: pkg, dependencyVersion: "1", path: "x", transport: "pigeon", source };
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
