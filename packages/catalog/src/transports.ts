/**
 * The transports of each package, from a scan of its published code. The command `facts --files published` of
 * codeatlas gives the global names that each file uses. `transportUses` keeps the names that `transportGlobals` gives
 * to a transport. `addTransportScan` puts the rows of a new scan into the tables. The script `scripts/transports.ts`
 * makes the scan.
 *
 * A package can also open its transport through a dependency, for example `@anycable/web` through `@anycable/core`.
 * `registryDependencies` reads the dependencies of a manifest, and `dependencyTransports` gives their transports.
 */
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

/** One dependency that the scan read: the package that needs it, and the version that the scan unpacked. */
export interface ScannedDependency {
  readonly package: string;
  readonly version: string;
  readonly dependency: string;
  readonly unpacked: ScannedPackage;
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
 * This function gives one row for each transport of each scanned dependency, with the same rules as `transportUses`.
 * The rows come in the order of the key of the table `dependencyTransports`.
 */
export function dependencyTransports(records: readonly unknown[], scanned: readonly ScannedDependency[], globals: readonly TransportGlobal[], source: string): DependencyTransport[] {
  const unpacked = new Map(scanned.map((one) => [one.unpacked.repo, one.unpacked]));
  const found = new Map<string, Set<string>>();
  for (const use of transportUses(records, [...unpacked.values()], globals, source)) {
    const id = `${use.package}@${use.version}`;
    found.set(id, (found.get(id) ?? new Set<string>()).add(use.transport));
  }
  const rows = scanned.flatMap((one) =>
    [...(found.get(`${one.unpacked.package}@${one.unpacked.version}`) ?? [])].map((transport) => ({
      package: one.package,
      version: one.version,
      dependency: one.dependency,
      dependencyVersion: one.unpacked.version,
      transport,
      source,
    })),
  );
  const key = (row: DependencyTransport): string => [row.package, row.dependency, row.transport].join("\u0000");
  return rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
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
  /** The packages whose dependencies the scan read without a failure. */
  readonly dependents: readonly string[];
  readonly dependencyRows: readonly DependencyTransport[];
}

/**
 * This function adds the source of a new scan and its rows. The new rows replace all old rows of the scanned packages,
 * because the old rows tell about older versions. The rows of the other packages stay. It throws an error when the
 * tables already have the source id. `parseCatalog` checks the rest.
 */
export function addTransportScan(tables: TransportTables, source: Source, scan: TransportScan): TransportTables {
  if (tables.sources.some((one) => one.id === source.id)) throw new Error(`The table sources already has the source ${source.id}.`);
  const scanned = new Set(scan.packages);
  const dependents = new Set(scan.dependents);
  const stray = scan.rows.find((row) => !scanned.has(row.package) || row.source !== source.id);
  if (stray !== undefined) throw new Error(`The row of ${stray.package} ${stray.file} is not a row of the scan ${source.id}.`);
  const strayDependency = scan.dependencyRows.find((row) => !dependents.has(row.package) || row.source !== source.id);
  if (strayDependency !== undefined) throw new Error(`The row of ${strayDependency.package} ${strayDependency.dependency} is not a row of the scan ${source.id}.`);
  return {
    sources: [...tables.sources, source],
    packageTransports: [...tables.packageTransports.filter((row) => !scanned.has(row.package)), ...scan.rows],
    dependencyTransports: [...tables.dependencyTransports.filter((row) => !dependents.has(row.package)), ...scan.dependencyRows],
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
  { package: "event-source-polyfill", transport: "xhr" },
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
