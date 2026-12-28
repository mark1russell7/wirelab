/**
 * The gate of the public rig for a probe of a security class. Such a probe can find a fault that is not public yet. So
 * the public rig starts it only on a package with a public finding of the class. That project chose a public channel
 * for faults of the class. Each other run goes to the private repository `wirelab-held`.
 *
 * Each start of the gate gives a span, the count of its problems by kind and an error record (`check-telemetry.ts`).
 */
import type { Catalog, UpstreamState } from "@wirelab/catalog";
import { observeCheck, type CheckResult } from "./check-telemetry.ts";

/** The states of an upstream row that make its finding public. */
const PUBLIC_STATES: ReadonlySet<UpstreamState> = new Set(["issue-open", "pr-open", "merged", "released", "fixed-by-others", "declined", "closed"]);

/** The kind of a problem. `unknown-class`: the catalog has no such class. `held`: the runs go to `wirelab-held`. */
export type PublicRunProblemKind = "unknown-class" | "held";

/** One problem of the gate, with its text. A problem of the kind `held` has its package. */
export interface PublicRunProblem {
  readonly kind: PublicRunProblemKind;
  readonly package?: string;
  readonly text: string;
}

/** The error of the gate. It holds each problem as a record. */
export class PublicRunError extends Error {
  readonly problems: readonly PublicRunProblem[];

  constructor(problems: readonly PublicRunProblem[]) {
    super(problems.map((problem) => problem.text).join("\n"));
    this.name = "PublicRunError";
    this.problems = problems;
  }
}

/** The name of the gate of the public runs in the telemetry. */
export const PUBLIC_RUN_CHECK = "public-run";

/** The tables of the catalog that the gate reads. */
export type PublicRunTables = Pick<Catalog, "classes" | "findings" | "findingClasses" | "upstream">;

/**
 * This function finds the problems of the gate for the class `classId` and the packages `packages`, with no span. A
 * caller that examines many pairs uses it, for example the sweep of the classes. A gate uses `checkPublicRun`.
 */
export function findPublicRunProblems(catalog: PublicRunTables, classId: string, packages: readonly string[]): PublicRunProblem[] {
  const bugClass = catalog.classes.find((one) => one.id === classId);
  if (bugClass === undefined) return [{ kind: "unknown-class", text: `The catalog has no class ${classId}.` }];
  if (bugClass.security !== "yes") return [];
  const ofClass = new Set(catalog.findingClasses.filter((one) => one.class === classId).map((one) => one.finding));
  const isPublic = (finding: string): boolean => catalog.upstream.some((row) => row.finding === finding && PUBLIC_STATES.has(row.state));
  return [...new Set(packages)]
    .filter((name) => !catalog.findings.some((finding) => finding.package === name && ofClass.has(finding.id) && isPublic(finding.id)))
    .map((name) => ({ kind: "held", package: name, text: `${name}: ${classId} is a security class, and the package has no public finding of it. Its runs go to wirelab-held.` }));
}

/**
 * This function starts the gate for the class `classId` and the packages `packages` in a span, and gives its result
 * as data. A class that is not a security class gives no problem.
 */
export function checkPublicRun(catalog: Catalog, classId: string, packages: readonly string[]): CheckResult<PublicRunProblem, PublicRunError> {
  return observeCheck({
    name: PUBLIC_RUN_CHECK,
    attributes: { "rig.class": classId },
    find: () => findPublicRunProblems(catalog, classId, packages),
    kindOf: (problem) => problem.kind,
    errorOf: (problems) => new PublicRunError(problems),
  });
}

/**
 * This function gives each package of `packages` that the public rig cannot examine with the probe of the class
 * `classId`, as one line of text. A class that is not a security class gives no problem.
 */
export function publicRunProblems(catalog: Catalog, classId: string, packages: readonly string[]): string[] {
  return checkPublicRun(catalog, classId, packages).problems.map((problem) => problem.text);
}
