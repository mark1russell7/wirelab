/**
 * The scan of the transports of each package of the catalog, for the workflow `transports.yml`. For each package, the
 * script gets the tarball of its latest version with `npm pack`, without its scripts. It makes each tarball a git
 * repository with one commit, because codeatlas reads git repositories. Then the command `facts --files published` of
 * codeatlas gives the global names that each published file uses.
 *
 * The script also gets each package that a manifest names in `dependencies`, in the newest version of its range, and the
 * dependencies of each dependency. A row of a dependency has the path of names from the package to it.
 *
 * With `--only`, the script scans the first packages of the catalog and the packages of `TRANSPORT_PROOFS`. The exit code
 * is 1 when a proof is not in the rows. A scan of all packages writes such a proof in the summary only.
 *
 * One file can end the process of codeatlas. Thus the script reads the packages in parts, and it divides a part that
 * fails. A package that fails alone is a failure of the summary, and its old rows stay in the tables.
 *
 * The script keeps the names that the table `transportGlobals` gives to a transport. It adds one source and its rows to
 * the files `sources.json`, `package-transports.json` and `dependency-transports.json` of the catalog, in their
 * canonical form. The new rows replace the old rows of each scanned package. It writes a summary in Markdown to
 * `--summary`, or to the standard output.
 *
 * The commands start with argv and no shell. Without a scanned package, the script writes no file and gives the exit
 * code 1.
 *
 * Start: `node scripts/transports.ts --atlas=<codeatlas folder> --work=<empty folder> [--summary=<file>] [--only=<count>]`
 */
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { isRecord } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";
import {
  TABLE_FILES,
  TRANSPORT_PROOFS,
  addTransportScan,
  catalog,
  commandFailure,
  dependencyGaps,
  dependencyTransports,
  missingProofs,
  parseCatalog,
  rawTables,
  readDependencies,
  readInParts,
  tableText,
  transportUses,
  type ScannedPackage,
  type Source,
} from "../packages/catalog/src/index.ts";
import { observeWork } from "../packages/rig/src/check-telemetry.ts";
import { startTelemetry } from "../packages/rig/src/telemetry.ts";

const DATA = join(import.meta.dirname, "..", "packages", "catalog", "src", "data");
/** The author of the one commit of each package repository. It names no person. */
const GIT_AUTHOR = ["-c", "user.name=transport-scan", "-c", "user.email=transport-scan@example.invalid", "-c", "commit.gpgsign=false"];

const option = (name: string): string | undefined => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const atlas = option("atlas");
const work = option("work");
const only = option("only");
const summaryFile = option("summary");
if (atlas === undefined || work === undefined) throw new Error("The script needs --atlas=<codeatlas folder> and --work=<empty folder>.");
if (only !== undefined && !/^[1-9][0-9]*$/.test(only)) throw new Error(`--only=${only} is not a count of 1 or more.`);
const all = catalog.packages.map((one) => one.name);
const names = only === undefined ? all : [...new Set([...all.slice(0, Number(only)), ...TRANSPORT_PROOFS.map((one) => one.package)])];

const log = (text: string): void => console.log(`${new Date().toISOString()} ${text}`);
const run = (command: string, args: readonly string[], cwd: string): string => execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

/** The spans, the durations and the error records of the scan. They leave the process only with an OTLP endpoint. */
const telemetry = await startTelemetry({ ...process.env, OTEL_SERVICE_NAME: process.env["OTEL_SERVICE_NAME"] ?? "wirelab-transports" });

const root = resolve(work);
const tarballs = join(root, "tarballs");
await mkdir(tarballs, { recursive: true });

/** The largest number of failures in the summary of the job. The source of the scan has the count of all failures. */
const FAILURE_LINES = 200;

/** The number of packages in one start of codeatlas. */
const PART_SIZE = 40;

/** The packages that the scan read, and the reason of each package that it did not read. */
let scanned: ScannedPackage[] = [];
const failures: string[] = [];

/** The unpacked packages, by the name and the range of the request, and by the name and the version of the tarball. */
const unpacked = new Map<string, ScannedPackage>();
/** The count of the package repositories. It gives each new repository its name. */
let repositories = 0;

/** This function gives the package of a request. It gets the same request only one time. */
async function unpack(name: string, range: string): Promise<ScannedPackage> {
  const request = `${name}@${range}`;
  return unpacked.get(request) ?? (await observeWork("transports-unpack", { "transports.request": request }, () => getPackage(request)));
}

/** This function gets one package of the registry and makes its files a git repository. It makes one repository for each version. */
async function getPackage(request: string): Promise<ScannedPackage> {
  const packed = JSON.parse(run("npm", ["pack", request, "--ignore-scripts", "--json", "--pack-destination", tarballs], root)) as readonly {
    readonly filename: string;
    readonly name: string;
    readonly version: string;
  }[];
  const first = packed[0];
  if (first === undefined) throw new Error("npm pack gave no tarball.");
  const id = `=${first.name}@${first.version}`;
  let one = unpacked.get(id);
  if (one === undefined) {
    const repo = `p${String(repositories++).padStart(4, "0")}`;
    const folder = join(root, "packages", repo);
    await mkdir(folder, { recursive: true });
    run("tar", ["-xzf", join(tarballs, first.filename), "-C", folder, "--strip-components=1"], root);
    run("git", ["init", "-q"], folder);
    run("git", ["add", "-A", "-f"], folder);
    run("git", [...GIT_AUTHOR, "commit", "-q", "--allow-empty", "-m", `${first.name}@${first.version}`], folder);
    one = { repo, package: first.name, version: first.version };
    unpacked.set(id, one);
    log(`${first.name}@${first.version}: unpacked`);
  }
  unpacked.set(request, one);
  return one;
}

for (const name of names) {
  try {
    scanned.push(await unpack(name, "latest"));
  } catch (error) {
    failures.push(`${name}: ${errorMessage(error).split("\n")[0] ?? ""}`);
  }
}

/** The number of the packages of the catalog that the script unpacked. The other packages of the graph are dependencies. */
const packageCount = scanned.length;

/**
 * The time in minutes for the read of the dependencies. The job has 120 minutes, and the script writes the tables only at
 * its end. The CI run of 2026-12-23 used 14 minutes for 944 packages, with the read of their facts. Thus 45 minutes of
 * requests leave time for the facts of these packages. The read of the direct dependencies comes first. After this
 * time, each new package is a gap, and the script still writes the tables.
 */
const DEPENDENCY_MINUTES = 45;
const lastRequest = Date.now() + DEPENDENCY_MINUTES * 60_000;

/** The dependencies of the packages, and the dependencies of each dependency. */
const graph = await observeWork("transports-dependencies", { "transports.packages": packageCount }, () => readDependencies(scanned, {
  manifest: async (one) => JSON.parse(await readFile(join(root, "packages", one.repo, "package.json"), "utf8")) as unknown,
  unpack: ({ name, range }) => {
    if (Date.now() > lastRequest && !unpacked.has(`${name}@${range}`)) throw new Error(`The ${String(DEPENDENCY_MINUTES)} minutes for the dependencies are over.`);
    return unpack(name, range);
  },
}));
for (const { from, name, error } of graph.failures) failures.push(`${from.package}@${from.version}, ${name === null ? "the manifest" : `the dependency ${name}`}: ${errorMessage(error).split("\n")[0] ?? ""}`);
const outside = graph.outside.map(({ from, name }) => `${from.package}@${from.version}: ${name}`);
log(`the graph has ${String(graph.packages.size)} packages and ${String(graph.edges.length)} dependencies`);

/**
 * The facts of all packages are longer than the longest string of Node.js, so the script reads them one line at a time.
 * It keeps the file records, and only the transport globals of each blob record.
 */
const transportNames = new Set(catalog.transportGlobals.map((one) => one.global));
const records: unknown[] = [];
let starts = 0;

/** This function reads the facts of the packages of one part. The records of a part that fails do not go into `records`. */
async function readFacts(part: readonly ScannedPackage[]): Promise<void> {
  const factsFile = join(root, `facts-${String(starts++)}.jsonl`);
  const folders = part.map((one) => `${one.repo}=${join(root, "packages", one.repo)}`);
  run("node", [join(resolve(atlas ?? ""), "packages", "atlas", "src", "cli.ts"), "facts", "--files", "published", "--out", factsFile, ...folders], resolve(atlas ?? ""));
  const found: unknown[] = [];
  for await (const line of createInterface({ input: createReadStream(factsFile, "utf8"), crlfDelay: Infinity })) {
    if (line.trim() === "") continue;
    const record = JSON.parse(line) as { kind?: unknown; key?: unknown; facts?: { ok?: unknown; facts?: { globals?: unknown } } };
    if (record.kind === "file") found.push(record);
    else if (record.kind === "blob") {
      const globals = record.facts?.facts?.globals;
      const kept = Array.isArray(globals) ? globals.filter((one) => isRecord(one) && transportNames.has(String(one["name"]))) : globals;
      found.push({ kind: "blob", key: record.key, facts: { ok: record.facts?.ok, facts: { globals: kept } } });
    }
  }
  for (const record of found) records.push(record);
  await rm(factsFile);
}

/** The repositories: one for each package and each dependency. Two requests can give one repository. */
const repositoriesToRead = [...new Map([...unpacked.values()].map((one) => [one.repo, one])).values()];
const unread = await readInParts(repositoriesToRead, PART_SIZE, (part) => observeWork("transports-facts", { "transports.packages": part.length }, () => readFacts(part)));
log(`codeatlas read ${String(repositoriesToRead.length - unread.length)} of ${String(repositoriesToRead.length)} package folders in ${String(starts)} starts`);
for (const { item, error } of unread) failures.push(`${item.package}@${item.version}: codeatlas ended with ${commandFailure(error)}`);
/** A package with no facts keeps its old rows. A dependency with no facts is a gap of each package that reaches it. */
const noFacts = new Set(unread.map(({ item }) => item.repo));
scanned = scanned.filter((one) => !noFacts.has(one.repo));
const gaps = dependencyGaps(graph, scanned, noFacts);

if (scanned.length === 0) {
  console.error("The scan read no package, so the script writes no file.");
  for (const failure of failures.slice(0, 20)) console.error(failure);
  await telemetry.shutdown();
  process.exit(1);
}

const atlasCommit = run("git", ["rev-parse", "HEAD"], resolve(atlas)).trim();

const at = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const source: Source = {
  id: `transports-${at.slice(0, 10)}-${String(process.env["GITHUB_RUN_ID"] ?? "local")}`,
  at,
  what: "The global names of the published files of the latest version of each package, and of its dependencies, from codeatlas facts --files published.",
  note: `${String(scanned.length)} of ${String(names.length)} packages, with ${String(graph.packages.size - packageCount)} dependencies. codeatlas ${atlasCommit.slice(0, 12)}. Failures: ${String(failures.length)}.`,
};
const rows = transportUses(records, scanned, catalog.transportGlobals, source.id);
const dependencyRows = dependencyTransports(records, graph, scanned, catalog.transportGlobals, source.id);
const tables = addTransportScan(
  { sources: catalog.sources, packageTransports: catalog.packageTransports, dependencyTransports: catalog.dependencyTransports },
  source,
  { packages: scanned.map((one) => one.package), rows, dependencyRows, gaps },
);
parseCatalog({ ...rawTables, ...tables });

const packagesOf = new Map<string, Set<string>>();
for (const row of rows) packagesOf.set(row.transport, (packagesOf.get(row.transport) ?? new Set()).add(row.package));
const withTransport = new Set(rows.map((row) => row.package));
const through = new Map<string, Set<string>>();
for (const row of dependencyRows) through.set(row.package, (through.get(row.package) ?? new Set()).add(`${row.transport} (${row.path})`));
const without = scanned.filter((one) => !withTransport.has(one.package)).map((one) => one.package);
const lines = [
  `## The transports of the packages, ${at}`,
  "",
  source.note ?? "",
  "",
  "| Transport | Packages |",
  "| --- | --- |",
  ...[...packagesOf.entries()].sort((a, b) => b[1].size - a[1].size).map(([transport, set]) => `| \`${transport}\` | ${String(set.size)} |`),
  "",
];
if (without.length > 0) {
  lines.push("### The packages with no transport global of their own", "", "| Package | The transports of its dependencies |", "| --- | --- |");
  lines.push(...without.map((one) => `| \`${one}\` | ${[...(through.get(one) ?? [])].join(", ") || "none"} |`), "");
}
if (outside.length > 0) lines.push("### Dependencies that are not in the registry", "", ...outside.map((one) => `- ${one}`), "");
if (gaps.size > 0) {
  lines.push("### Packages with a dependency that the scan could not read", "", ...[...gaps].map(([name, missing]) => `- ${name}: ${[...missing].join(", ")}`), "");
}
const unproven = missingProofs(TRANSPORT_PROOFS, rows, dependencyRows).map((one) => `${one.package}: ${one.transport}${one.dependency === undefined ? "" : ` through ${one.dependency}`}`);
if (unproven.length > 0) lines.push("### Transports that the scan must find, and did not find", "", ...unproven.map((one) => `- ${one}`), "");
if (failures.length > 0) lines.push("### Failures", "", ...failures.slice(0, FAILURE_LINES).map((one) => `- ${one}`), "");
if (failures.length > FAILURE_LINES) lines.push(`${String(failures.length - FAILURE_LINES)} more failures are not in this list.`, "");
const summary = `${lines.join("\n")}\n`;
if (summaryFile === undefined) console.log(summary);
else await appendFile(summaryFile, summary);

await writeFile(join(DATA, TABLE_FILES.sources), tableText("sources", tables.sources));
await writeFile(join(DATA, TABLE_FILES.packageTransports), tableText("packageTransports", tables.packageTransports));
await writeFile(join(DATA, TABLE_FILES.dependencyTransports), tableText("dependencyTransports", tables.dependencyTransports));
log(`wrote ${String(rows.length)} rows of packages and ${String(dependencyRows.length)} rows of dependencies of the source ${source.id} (${String((await readdir(join(root, "packages"))).length)} package folders)`);
if (only !== undefined && unproven.length > 0) {
  console.error(`The trial did not find these transports: ${unproven.join(", ")}`);
  process.exitCode = 1;
}
await telemetry.shutdown();
