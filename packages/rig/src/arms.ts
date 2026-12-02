/**
 * The arms of a probe. An arm builds a package from a commit and puts the build in place of the release that the
 * workspace installs. The arm `fixed` builds the commit of a fix, and the probe expects no fail. The arm `base` builds
 * the parent of the fix with the same steps, and the probe expects the known fails. Thus the base arm shows that the
 * build alone does not change the result. The workflow `rig-arms.yml` starts each arm.
 */
import data from "./arms.json" with { type: "json" };

/** The two kinds of arm. */
export const ARM_KINDS = ["base", "fixed"] as const;
export type ArmKind = (typeof ARM_KINDS)[number];

/** One fix that the rig builds. */
export interface Arm {
  /** The id of the arm: the repository and the number of the fix. */
  readonly id: string;
  /** The class of the probe that the arm proves. */
  readonly class: string;
  /** The ids of the targets that use the package. The probe examines each of them on the build. */
  readonly targets: readonly string[];
  /** The npm name of the package that the build replaces. */
  readonly package: string;
  /** The GitHub repository of the commits, as `owner/name`. */
  readonly repository: string;
  /** The commit before the fix. */
  readonly base: string;
  /** The commit of the fix. An arm has a fix commit or a patch, not the two. */
  readonly fix?: string;
  /** The patch of the fix, a file of this package, that the arm applies on the base commit. */
  readonly patch?: string;
  /** The link to the fix upstream. */
  readonly fixLink: string;
  /** The shell command that builds the package in the root of the repository. */
  readonly build: string;
  /** The folder of the package in the repository. */
  readonly folder: string;
  /** The folders of the build that replace the folders of the installed package. The folder `.` replaces the whole package. */
  readonly copy: readonly string[];
  /** The folders of a sparse checkout of a large repository. The folder of the package is inside one of them. Without it, the arm checks out all files. */
  readonly sparse?: readonly string[];
  /**
   * The cells that the fix closes, each as `target | cell`. An outside fix can close a part of the class. Without this
   * field, the fix closes each fail of the probe.
   */
  readonly covers?: readonly string[];
  /**
   * The rungs of the arm after the rung `process`. With `container`, the arm job also starts the container arm of the
   * probe of its class, through a fault proxy in a Docker container.
   */
  readonly rungs?: readonly string[];
}

/** The rungs that an arm can have after the rung `process`. */
export const ARM_RUNGS: readonly string[] = ["container"];

/** The arms of the rig. */
export const ARMS: readonly Arm[] = data;

/**
 * This function gives each problem of the arms. A problem is a duplicate id, a target that the rig does not have or a
 * bad commit. A patch that `patchExists` does not find is also a problem.
 */
export function armProblems(arms: readonly Arm[], targets: readonly string[], patchExists: (path: string) => boolean = () => true): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const commit = /^[0-9a-f]{40}$/;
  for (const arm of arms) {
    if (ids.has(arm.id)) problems.push(`${arm.id}: the id is not unique.`);
    ids.add(arm.id);
    if (arm.targets.length === 0) problems.push(`${arm.id}: the arm names no target.`);
    for (const target of arm.targets) if (!targets.includes(target)) problems.push(`${arm.id}: the rig has no target "${target}".`);
    if ((arm.fix === undefined) === (arm.patch === undefined)) problems.push(`${arm.id}: the arm has a fix commit or a patch, and not the two.`);
    if (!commit.test(arm.base) || (arm.fix !== undefined && !commit.test(arm.fix))) problems.push(`${arm.id}: each commit is a full SHA of 40 hex digits.`);
    if (arm.base === arm.fix) problems.push(`${arm.id}: the base and the fix are the same commit.`);
    if (arm.patch !== undefined && !patchExists(arm.patch)) problems.push(`${arm.id}: the patch "${arm.patch}" does not exist.`);
    if (arm.copy.length === 0) problems.push(`${arm.id}: the arm copies no folder.`);
    for (const rung of arm.rungs ?? []) if (!ARM_RUNGS.includes(rung)) problems.push(`${arm.id}: the rig has no rung "${rung}" for an arm.`);
    if (arm.sparse !== undefined && !arm.sparse.some((path) => arm.folder === path || arm.folder.startsWith(`${path}/`))) {
      problems.push(`${arm.id}: the sparse checkout does not hold the folder "${arm.folder}".`);
    }
  }
  return problems;
}

/**
 * This function gives each problem of the fail lines `fails` of a run of an arm. On the base commit, each covered cell
 * fails. On the commit of the fix, no covered cell fails. An arm with no `covers` covers each fail.
 */
export function armRunProblems(arm: Arm, kind: ArmKind, fails: readonly string[]): string[] {
  const inCell = (line: string, cell: string): boolean => line === cell || line.startsWith(`${cell} | `);
  if (arm.covers === undefined) {
    if (kind === "fixed") return fails.map((line) => `The fix does not close: ${line}`);
    return fails.length > 0 ? [] : ["The base commit gives no fail."];
  }
  const covers = arm.covers;
  if (kind === "fixed") return fails.filter((line) => covers.some((cell) => inCell(line, cell))).map((line) => `The fix does not close: ${line}`);
  return covers.filter((cell) => !fails.some((line) => inCell(line, cell))).map((cell) => `The base commit does not fail: ${cell}`);
}

/** The arm of this run, from the environment variables `RIG_ARM` (the id) and `RIG_ARM_KIND`, or undefined. */
export function currentArm(env: Readonly<Record<string, string | undefined>>): { arm: Arm; kind: ArmKind } | undefined {
  const id = env["RIG_ARM"];
  if (id === undefined || id === "") return undefined;
  const arm = ARMS.find((one) => one.id === id);
  const kind = env["RIG_ARM_KIND"];
  if (arm === undefined) throw new Error(`The rig has no arm "${id}".`);
  if (kind !== "base" && kind !== "fixed") throw new Error(`RIG_ARM_KIND is "${kind ?? ""}". It is base or fixed.`);
  return { arm, kind };
}
