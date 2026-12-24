/**
 * The reach of a change in a checkout: this module reads the change with `git`, and `arm-reach.ts` tells which arms the
 * change can alter. The plan job of `rig-arms.yml` uses it through `arm-plan.ts`, and a person or an agent uses it
 * through the procedure `rig.arms.reach`.
 *
 * The plan job has no install, so this module imports only `node:` modules and `arm-reach.ts`. The caller can give its own
 * start of `git`. The procedure gives one with a span.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ARMS_FILE, CATALOG_DATA, FINDING_CLASSES, LOCKFILE, RIG, armReach, lockVerdict, planOf, type ArmPlan, type LockReader, type LockVerdict } from "./arm-reach.ts";
import type { Arm } from "./arms.ts";

/** This type is a start of `git` with its arguments. It gives the output, and it throws when `git` fails. */
export type Git = (args: readonly string[]) => string;

/** This function gives the start of `git` in the folder `root`, with no shell. */
export function gitIn(root: string): Git {
  return (args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

/** The input of `reachOfChange`. */
export interface ChangeInput {
  /** The root of the checkout. */
  readonly root: string;
  /** The commit before the change. The change goes from it to `HEAD`. The empty tree gives each arm. */
  readonly base: string;
  /** The start of `git`. The default is `gitIn(root)`. */
  readonly git?: Git;
  /**
   * The file of the entry `/lockfile` of `@mark1russell7/package-id`. With it, a change of the lockfile reaches an arm
   * only when it alters the closure of the rig (`lockVerdict`). Without it, or when a read fails, the change reaches each arm.
   */
  readonly lockReader?: string;
}

/** The arms that a change can alter, with the plan of their jobs. */
export interface ChangeReach {
  /** The count of all arms. */
  readonly total: number;
  /** The id of each reached arm, with the paths of the change that reach it. */
  readonly reach: ReadonlyMap<string, readonly string[]>;
  readonly plan: ArmPlan;
  /** The lines about the change of the lockfile, for a person. */
  readonly notes: readonly string[];
}

/** This function gives the lines of `text` that are not empty. */
const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

/** This function gives the result of `read`, or undefined when it throws. */
function maybe<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** This function gives the id of the tree of `base`. A text that starts with `-` is not an option of `git`. */
function treeOf(git: Git, base: string): string {
  const tree = maybe(() => git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${base}^{tree}`]).trim());
  if (tree === undefined || !/^[0-9a-f]{40,64}$/.test(tree)) throw new Error(`The checkout has no commit "${base}".`);
  return tree;
}

/** This function gives the map of the pairs that have a text. */
const known = (pairs: readonly (readonly [string, string | undefined])[]): Map<string, string> => new Map(pairs.filter((pair): pair is [string, string] => pair[1] !== undefined));

/** This function gives the arms that the change from `base` to `HEAD` can alter, and the plan of their jobs. */
export async function reachOfChange({ root, base, lockReader = "", git = gitIn(root) }: ChangeInput): Promise<ChangeReach> {
  const tree = treeOf(git, base);
  const now = (path: string): string => readFileSync(join(root, path), "utf8");
  const nowOrNone = (path: string): string | undefined => (existsSync(join(root, path)) ? now(path) : undefined);
  const before = (path: string): string => git(["show", `${tree}:${path}`]);

  const arms = JSON.parse(now(ARMS_FILE)) as Arm[];
  const baseArms = maybe(() => JSON.parse(before(ARMS_FILE)) as Arm[]);
  const changed = lines(git(["diff", "--name-only", tree, "HEAD"]));
  const sources = lines(git(["ls-files", `${RIG}/src`])).filter((path) => path.endsWith(".ts"));
  const texts = known(sources.map((path) => [path, now(path)]));
  // The text before the change of each changed source file of the rig. A file that the commit before does not have is new.
  const baseFiles = new Set(lines(git(["ls-tree", "-r", "--name-only", tree, "--", `${RIG}/src`])));
  const baseTexts = known(changed.filter((path) => path.endsWith(".ts") && baseFiles.has(path)).map((path) => [path, before(path)]));
  // Each changed data file of the catalog and the links of the findings, before and after the change.
  const catalogPaths = [...new Set([...changed.filter((path) => path.startsWith(CATALOG_DATA) && path.endsWith(".json")), FINDING_CLASSES])];
  const catalog = {
    before: known(catalogPaths.map((path) => [path, maybe(() => before(path))])),
    after: known(catalogPaths.map((path) => [path, nowOrNone(path)])),
  };
  // The manifest of each package after the change. It tells which packages the rig uses through `workspace:`.
  const manifests = known(lines(git(["ls-files", "packages/*/package.json"])).map((path) => [path, nowOrNone(path)]));

  const notes: string[] = [];
  let lock: LockVerdict | undefined;
  if (lockReader !== "" && changed.includes(LOCKFILE)) {
    try {
      lock = lockVerdict((await import(pathToFileURL(lockReader).href)) as LockReader, before(LOCKFILE), now(LOCKFILE));
      notes.push(...lock.lines);
    } catch (error) {
      notes.push(`No verdict of ${LOCKFILE}, so its change reaches each arm: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const reach = armReach({ arms, baseArms, changed, texts, baseTexts, catalog, manifests, ...(lock === undefined ? {} : { lock }) });
  return { total: arms.length, reach, plan: planOf(arms, reach, manifests), notes };
}
