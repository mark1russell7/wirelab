/**
 * The plan job of the workflow `rig-arms.yml` starts this file with `node`, in the root of the repository. The argument
 * is the commit before the change. The file writes the line `matrix=<rows>` of the arms that the change reaches, and it
 * writes each reached arm with its paths to stderr. The job has no install, so the file uses `node:` modules and `git`.
 * The second argument `--smoke` keeps only the arm of the smoke run (`smokeRows`).
 *
 * The environment variable `LOCK_READER` names the file of the entry `/lockfile` of `@mark1russell7/package-id`, which
 * the job installs. Then a change of the lockfile reaches an arm only when it alters the closure of the rig
 * (`lockVerdict`). Without the file, or when a read fails, the change reaches each arm.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ARMS_FILE, CATALOG_DATA, FINDING_CLASSES, LOCKFILE, RIG, armReach, armRows, lockVerdict, smokeRows, type LockReader, type LockVerdict } from "./arm-reach.ts";
import type { Arm } from "./arms.ts";

const base = process.argv[2];
if (base === undefined || base === "") throw new Error("Give the commit before the change as the argument.");

/** This function starts `git` with `args`, with no shell, and gives its output. */
const git = (...args: string[]): string => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** This function gives the lines of `text` that are not empty. */
const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

const arms = JSON.parse(readFileSync(ARMS_FILE, "utf8")) as Arm[];
let baseArms: Arm[] | undefined;
try {
  baseArms = JSON.parse(git("show", `${base}:${ARMS_FILE}`)) as Arm[];
} catch {
  baseArms = undefined;
}
const changed = lines(git("diff", "--name-only", base, "HEAD"));
const texts = new Map(
  lines(git("ls-files", `${RIG}/src`))
    .filter((path) => path.endsWith(".ts"))
    .map((path) => [path, readFileSync(path, "utf8")] as const),
);
// The text before the change of each changed source file of the rig. A file that the commit before does not have is new.
const baseFiles = new Set(lines(git("ls-tree", "-r", "--name-only", base, "--", `${RIG}/src`)));
const baseTexts = new Map(
  changed.filter((path) => path.endsWith(".ts") && baseFiles.has(path)).map((path) => [path, git("show", `${base}:${path}`)] as const),
);
// Each changed data file of the catalog and the links of the findings, before and after the change.
const catalogPaths = [...new Set([...changed.filter((path) => path.startsWith(CATALOG_DATA) && path.endsWith(".json")), FINDING_CLASSES])];
const shown = (path: string): string | undefined => {
  try {
    return git("show", `${base}:${path}`);
  } catch {
    return undefined;
  }
};
const known = (pairs: [string, string | undefined][]): Map<string, string> => new Map(pairs.filter((pair): pair is [string, string] => pair[1] !== undefined));
const catalog = {
  before: known(catalogPaths.map((path) => [path, shown(path)])),
  after: known(catalogPaths.map((path) => [path, existsSync(path) ? readFileSync(path, "utf8") : undefined])),
};
// The manifest of each package after the change. It tells which packages the rig uses through `workspace:`.
const manifests = new Map(
  lines(git("ls-files", "packages/*/package.json"))
    .filter((path) => existsSync(path))
    .map((path) => [path, readFileSync(path, "utf8")] as const),
);
let lock: LockVerdict | undefined;
const reader = process.env["LOCK_READER"] ?? "";
if (reader !== "" && changed.includes(LOCKFILE)) {
  try {
    lock = lockVerdict((await import(pathToFileURL(reader).href)) as LockReader, git("show", `${base}:${LOCKFILE}`), readFileSync(LOCKFILE, "utf8"));
    process.stderr.write(`${lock.lines.join("\n")}\n`);
  } catch (error) {
    process.stderr.write(`No verdict of ${LOCKFILE}, so its change reaches each arm: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}
const reach = armReach({ arms, baseArms, changed, texts, baseTexts, catalog, manifests, ...(lock === undefined ? {} : { lock }) });
for (const [id, paths] of reach) process.stderr.write(`${id}: ${paths.join(", ")}\n`);
process.stderr.write(`The change reaches ${String(reach.size)} of ${String(arms.length)} arms.\n`);
const rows = armRows(arms.filter((arm) => reach.has(arm.id)));
const smoke = process.argv[3] === "--smoke";
if (smoke) process.stderr.write(`The smoke run keeps the arm ${smokeRows(rows)[0]?.id ?? "(none)"}.\n`);
process.stdout.write(`matrix=${JSON.stringify(smoke ? smokeRows(rows) : rows)}\n`);
