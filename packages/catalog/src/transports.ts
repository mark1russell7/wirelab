/**
 * The transports of each package, from a scan of its published code. The command `facts --files published` of
 * codeatlas gives the global names that each file uses. `transportUses` keeps the names that `transportGlobals` gives
 * to a transport. `addTransportScan` puts the rows of a new scan into the tables. The script `scripts/transports.ts`
 * makes the scan.
 *
 * A package can also open its transport through a dependency, for example `@anycable/web` through `@anycable/core`.
 * `registryDependencies` reads the dependencies of a manifest. `readDependencies` makes the graph of all dependencies, and
 * `dependencyTransports` gives their transports, each with the path of the names to the dependency.
 */
import { postorder, shortestPath, type PathEdge } from "@mark1russell7/collections/graph";
import { GLOBAL_USES, type DependencyTransport, type GlobalUse, type PackageTransport, type Source, type TransportGlobal } from "./schema.ts";

/** One package of a scan: the name of its repository in the facts, and its name and version on npm. */
export interface ScannedPackage {
  readonly repo: string;
  readonly package: string;
  readonly version: string;
}

/** The tables that a new scan changes. */
export interface TransportTables {
  readonly sources: readonly Source[];
  readonly packageTransports: readonly PackageTransport[];
  readonly dependencyTransports: readonly DependencyTransport[];
}

/** One dependency of a manifest: its name, and the range or the alias that the manifest asks for. */
export interface Dependency {
  readonly name: string;
  readonly range: string;
}

/** The dependencies of a package that the registry has, and the names of the others. */
export interface ManifestDependencies {
  readonly registry: readonly Dependency[];
  readonly other: readonly string[];
}

/** One edge of the dependency graph: the manifest of the folder `from` names a dependency, and the folder `to` holds it. */
export interface DependencyEdge {
  readonly from: string;
  readonly to: string;
  /** The name of the dependency in the manifest. An alias has the name of the alias. */
  readonly name: string;
}

/**
 * One dependency that the scan could not get, and the error of the request. The name is `null` when the scan could not
 * read the manifest of `from`.
 */
export interface DependencyFailure {
  readonly from: ScannedPackage;
  readonly name: string | null;
  readonly error: unknown;
}

/** The graph of the dependencies of a scan. The folder names of the packages are its nodes. */
export interface DependencyGraph {
  /** Each package of the graph, by its folder: the packages of the scan and all their dependencies. */
  readonly packages: ReadonlyMap<string, ScannedPackage>;
  readonly edges: readonly DependencyEdge[];
  readonly failures: readonly DependencyFailure[];
  /** The dependencies that are not in the registry, each with the package that names it. */
  readonly outside: readonly { readonly from: ScannedPackage; readonly name: string }[];
}

/** How `readDependencies` gets the manifest of a package, and the newest version of a range. */
export interface DependencyReader {
  readonly manifest: (one: ScannedPackage) => Promise<unknown>;
  readonly unpack: (dependency: Dependency) => Promise<ScannedPackage>;
}

interface GlobalFact {
  readonly name: string;
  readonly use: GlobalUse;
  readonly line: number;
  readonly count: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** This function gives the global facts of a blob record of codeatlas, or undefined when the parse of the blob failed. */
function globalsOf(record: Record<string, unknown>): readonly GlobalFact[] | undefined {
  const outer = record["facts"];
  if (!isRecord(outer) || outer["ok"] !== true || !isRecord(outer["facts"])) return undefined;
  const globals = outer["facts"]["globals"];
  if (!Array.isArray(globals)) return undefined;
  return globals.filter(
    (g): g is GlobalFact =>
      isRecord(g) && typeof g["name"] === "string" && (GLOBAL_USES as readonly unknown[]).includes(g["use"]) && Number.isInteger(g["line"]) && Number.isInteger(g["count"]),
  );
}

/**
 * This function gives one row for each use of a transport global in a file of a scanned package. The records are the
 * lines of the output of `codeatlas facts`. A file record names a repository, a path and a blob. A blob record holds
 * the facts of the blob under the key `<blob>:<language>:<facts version>`. The rows come in the order of the key of
 * the table `packageTransports`.
 */
export function transportUses(records: readonly unknown[], scanned: readonly ScannedPackage[], globals: readonly TransportGlobal[], source: string): PackageTransport[] {
  const byRepo = new Map(scanned.map((one) => [one.repo, one]));
  const transportOf = new Map(globals.map((g) => [g.global, g.transport]));
  const factsOfBlob = new Map<string, readonly GlobalFact[]>();
  for (const record of records) {
    if (!isRecord(record) || record["kind"] !== "blob" || typeof record["key"] !== "string") continue;
    const facts = globalsOf(record);
    if (facts !== undefined) factsOfBlob.set(record["key"].split(":")[0] ?? "", facts);
  }
  const rows: PackageTransport[] = [];
  for (const record of records) {
    if (!isRecord(record) || record["kind"] !== "file" || record["test"] === true) continue;
    const pkg = typeof record["repo"] === "string" ? byRepo.get(record["repo"]) : undefined;
    if (pkg === undefined || typeof record["path"] !== "string" || typeof record["blob"] !== "string") continue;
    for (const fact of factsOfBlob.get(record["blob"]) ?? []) {
      const transport = transportOf.get(fact.name);
      if (transport === undefined) continue;
      rows.push({ package: pkg.package, version: pkg.version, transport, global: fact.name, use: fact.use, file: record["path"], line: fact.line, count: fact.count, source });
    }
  }
  const key = (row: PackageTransport): string => [row.package, row.transport, row.file, row.global, row.use].join("\u0000");
  return rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** A name that npm accepts. It does not start with a dash, so a command does not read it as an option. */
const PACKAGE_NAME = /^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-zA-Z0-9~][a-zA-Z0-9._~-]*$/;
/** A range, an exact version, a tag, or the alias of a package of the registry. A URL, a path and a git address do not match. */
const REGISTRY_RANGE = /^(?:npm:(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-zA-Z0-9~][a-zA-Z0-9._~-]*(?:@[^:/]*)?|[^:/]*)$/;

/**
 * This function reads the field `dependencies` of a manifest. A dependency from a URL, a folder or a git repository is
 * not in the registry, so the scan does not get it. The packages `@types/*` hold no code, so the function skips them.
 */
export function registryDependencies(manifest: unknown): ManifestDependencies {
  const named = isRecord(manifest) && isRecord(manifest["dependencies"]) ? manifest["dependencies"] : {};
  const registry: Dependency[] = [];
  const other: string[] = [];
  for (const [name, range] of Object.entries(named)) {
    if (name.startsWith("@types/")) continue;
    if (typeof range === "string" && PACKAGE_NAME.test(name) && REGISTRY_RANGE.test(range)) registry.push({ name, range: range.trim() === "" ? "*" : range });
    else other.push(name);
  }
  return { registry, other };
}

/**
 * This function reads the dependencies of each package of `roots`, and the dependencies of each dependency. It reads each
 * folder one time, so a cycle of dependencies ends. A dependency that the reader cannot get is a failure of the result,
 * and the read of the others continues.
 */
export async function readDependencies(roots: readonly ScannedPackage[], reader: DependencyReader): Promise<DependencyGraph> {
  const packages = new Map(roots.map((one) => [one.repo, one]));
  const edges: DependencyEdge[] = [];
  const failures: DependencyFailure[] = [];
  const outside: { from: ScannedPackage; name: string }[] = [];
  // The loop also reads the packages that it adds to the map
  for (const from of packages.values()) {
    let manifest: unknown;
    try {
      manifest = await reader.manifest(from);
    } catch (error) {
      failures.push({ from, name: null, error });
      continue;
    }
    const found = registryDependencies(manifest);
    outside.push(...found.other.map((name) => ({ from, name })));
    for (const dependency of found.registry) {
      try {
        const to = await reader.unpack(dependency);
        if (!packages.has(to.repo)) packages.set(to.repo, to);
        edges.push({ from: from.repo, to: to.repo, name: dependency.name });
      } catch (error) {
        failures.push({ from, name: dependency.name, error });
      }
    }
  }
  return { packages, edges, failures, outside };
}

/** This function gives the folders that each root reaches in the graph. The root is one of them. */
function reachOf(graph: DependencyGraph, roots: readonly ScannedPackage[]): Map<ScannedPackage, readonly string[]> {
  const next = Map.groupBy(graph.edges, (edge) => edge.from);
  return new Map(roots.map((root) => [root, postorder(root.repo, (repo) => (next.get(repo) ?? []).map((edge) => edge.to))]));
}

/**
 * This function gives the names of the dependencies that the scan did not read, for each package of `roots`. The names are
 * the names of the manifests. `unread` has the folders that codeatlas could not read. A package with no gap is not in the
 * result. When the scan could not read the manifest of the package itself, its own name is a gap.
 */
export function dependencyGaps(graph: DependencyGraph, roots: readonly ScannedPackage[], unread: ReadonlySet<string>): Map<string, ReadonlySet<string>> {
  const failed = Map.groupBy(graph.failures, (one) => one.from.repo);
  const noManifest = new Set(graph.failures.filter((one) => one.name === null).map((one) => one.from.repo));
  const bad = Map.groupBy(graph.edges.filter((edge) => unread.has(edge.to) || noManifest.has(edge.to)), (edge) => edge.from);
  const gaps = new Map<string, ReadonlySet<string>>();
  for (const [root, reached] of reachOf(graph, roots)) {
    const names = new Set(reached.flatMap((repo) => [...(failed.get(repo) ?? []), ...(bad.get(repo) ?? [])].flatMap(({ name }) => name ?? [])));
    if (noManifest.has(root.repo)) names.add(root.package);
    if (names.size > 0) gaps.set(root.package, names);
  }
  return gaps;
}

/** The text between two names of the path of a dependency. No npm name has a space. */
const PATH_STEP = " > ";

/** The key of a row of `dependencyTransports`, as the table states it. */
const dependencyKey = (row: DependencyTransport): string => [row.package, row.dependency, row.dependencyVersion, row.transport].join("\u0000");

/**
 * This function gives one row for each transport of each dependency that a package of `roots` reaches, with the same rules
 * as `transportUses`. The path is the shortest path of names from the package to the dependency. Of two paths with the
 * same length, it is the path that the manifests name first. Another version of the package itself gives no row. The rows
 * come in the order of the key of the table `dependencyTransports`.
 */
export function dependencyTransports(
  records: readonly unknown[],
  graph: DependencyGraph,
  roots: readonly ScannedPackage[],
  globals: readonly TransportGlobal[],
  source: string,
): DependencyTransport[] {
  const idOf = (one: { readonly package: string; readonly version: string }): string => `${one.package}@${one.version}`;
  const found = new Map<string, Set<string>>();
  for (const use of transportUses(records, [...graph.packages.values()], globals, source)) found.set(idOf(use), (found.get(idOf(use)) ?? new Set<string>()).add(use.transport));
  const next = Map.groupBy(graph.edges, (edge) => edge.from);
  const rows: DependencyTransport[] = [];
  for (const [root, reached] of reachOf(graph, roots)) {
    const edges = reached.flatMap((repo) => next.get(repo) ?? []);
    const steps: readonly PathEdge<string>[] = edges.map(({ from, to }) => ({ from, to, weight: 1 }));
    for (const repo of reached) {
      const one = graph.packages.get(repo);
      const transports = one === undefined || one.package === root.package ? undefined : found.get(idOf(one));
      if (one === undefined || transports === undefined) continue;
      const way = shortestPath(steps, root.repo, repo);
      if (way.kind === "none") continue;
      const path = way.edges.map((index) => edges[index]?.name ?? "").join(PATH_STEP);
      for (const transport of transports) {
        rows.push({ package: root.package, version: root.version, dependency: one.package, dependencyVersion: one.version, path, transport, source });
      }
    }
  }
  return rows.sort((a, b) => (dependencyKey(a) < dependencyKey(b) ? -1 : dependencyKey(a) > dependencyKey(b) ? 1 : 0));
}

/** One item that no read of a part could read, and the error of its read. */
export interface PartFailure<T> {
  readonly item: T;
  readonly error: unknown;
}

/**
 * This function starts `read` on the items in parts of `size` items. When a read fails, the function divides the part
 * into two halves and reads each half. Thus one item that stops the reader does not stop the read of the others. The
 * result has each item that fails alone. The parts come in the order of the items, one at a time.
 *
 * codeatlas needs it: one file of one package can end its process, and then the facts of all packages are gone.
 */
export async function readInParts<T>(items: readonly T[], size: number, read: (part: readonly T[]) => Promise<void>): Promise<PartFailure<T>[]> {
  if (!Number.isInteger(size) || size < 1) throw new Error(`The size of a part is ${String(size)}, and it must be a whole number of 1 or more.`);
  const parts: (readonly T[])[] = [];
  for (let start = 0; start < items.length; start += size) parts.push(items.slice(start, start + size));
  const failures: PartFailure<T>[] = [];
  for (let part = parts.shift(); part !== undefined; part = parts.shift()) {
    try {
      await read(part);
    } catch (error) {
      const [first] = part;
      const half = Math.ceil(part.length / 2);
      if (part.length > 1) parts.unshift(part.slice(0, half), part.slice(half));
      else if (first !== undefined) failures.push({ item: first, error });
    }
  }
  return failures;
}

/**
 * This function gives a short reason for a command that failed: the signal or the exit code, and one line of the error
 * output. That line names a panic, or it is the last line. The message of Node.js holds only the full command line.
 */
export function commandFailure(error: unknown): string {
  if (!isRecord(error)) return String(error);
  const signal = error["signal"];
  const status = error["status"];
  const end = typeof signal === "string" ? `the signal ${signal}` : typeof status === "number" ? `the exit code ${String(status)}` : "no exit code";
  const output = typeof error["stderr"] === "string" ? error["stderr"].split("\n").map((line) => line.trim()).filter((line) => line !== "") : [];
  const line = output.find((one) => one.includes("panicked at")) ?? output.at(-1);
  return line === undefined ? end : `${end}, ${line.slice(0, 200)}`;
}

/** The rows of one scan, and the packages whose old rows they replace. */
export interface TransportScan {
  readonly packages: readonly string[];
  readonly rows: readonly PackageTransport[];
  readonly dependencyRows: readonly DependencyTransport[];
  /** The names of the dependencies that the scan could not read, for each package that has such a gap (`dependencyGaps`). */
  readonly gaps: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * This function adds the source of a new scan and its rows. The new rows replace all old rows of the scanned packages,
 * because the old rows tell about older versions. The rows of the other packages stay. An old dependency row also stays
 * when its path goes through a gap of the scan, and no new row has its key. The function throws an error when the tables
 * already have the source id. `parseCatalog` checks the rest.
 */
export function addTransportScan(tables: TransportTables, source: Source, scan: TransportScan): TransportTables {
  if (tables.sources.some((one) => one.id === source.id)) throw new Error(`The table sources already has the source ${source.id}.`);
  const scanned = new Set(scan.packages);
  const stray = scan.rows.find((row) => !scanned.has(row.package) || row.source !== source.id);
  if (stray !== undefined) throw new Error(`The row of ${stray.package} ${stray.file} is not a row of the scan ${source.id}.`);
  const strayDependency = scan.dependencyRows.find((row) => !scanned.has(row.package) || row.source !== source.id);
  if (strayDependency !== undefined) throw new Error(`The row of ${strayDependency.package} ${strayDependency.dependency} is not a row of the scan ${source.id}.`);
  const written = new Set(scan.dependencyRows.map(dependencyKey));
  const inGap = (row: DependencyTransport): boolean => [row.package, ...row.path.split(PATH_STEP)].some((name) => scan.gaps.get(row.package)?.has(name) === true);
  return {
    sources: [...tables.sources, source],
    packageTransports: [...tables.packageTransports.filter((row) => !scanned.has(row.package)), ...scan.rows],
    dependencyTransports: [...tables.dependencyTransports.filter((row) => !scanned.has(row.package) || (inGap(row) && !written.has(dependencyKey(row)))), ...scan.dependencyRows],
  };
}

/** One transport that a scan must find. With `dependency`, the package gets it through that dependency. */
export interface TransportProof {
  readonly package: string;
  readonly transport: string;
  readonly dependency?: string;
}

/**
 * The transports that prove a scan. `phoenix` and `event-source-polyfill` reach the browser only through an alias of the
 * global object. `@anycable/web` opens its socket only through a dependency. The trial of a pull request scans these
 * packages too, and it fails when one of the transports is not in its rows.
 */
export const TRANSPORT_PROOFS: readonly TransportProof[] = [
  { package: "phoenix", transport: "websocket" },
  { package: "phoenix", transport: "xhr" },
  { package: "phoenix", transport: "fetch" },
  { package: "event-source-polyfill", transport: "eventsource" },
  { package: "event-source-polyfill", transport: "xhr" },
  { package: "event-source-polyfill", transport: "fetch" },
  { package: "@anycable/web", transport: "websocket", dependency: "@anycable/core" },
];

/** This function gives the proofs that have no row in a scan. */
export function missingProofs(proofs: readonly TransportProof[], rows: readonly PackageTransport[], dependencyRows: readonly DependencyTransport[]): TransportProof[] {
  return proofs.filter((proof) =>
    proof.dependency === undefined
      ? !rows.some((row) => row.package === proof.package && row.transport === proof.transport)
      : !dependencyRows.some((row) => row.package === proof.package && row.dependency === proof.dependency && row.transport === proof.transport),
  );
}
