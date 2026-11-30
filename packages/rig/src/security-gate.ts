/**
 * The gate of the public rig for a probe of a security class. Such a probe can find a fault that is not public yet. So
 * the public rig starts it only on a package with a public finding of the class. That project chose a public channel
 * for faults of the class. Each other run goes to the private repository `wirelab-held`.
 */
import type { Catalog, UpstreamState } from "@wirelab/catalog";

/** The states of an upstream row that make its finding public. */
const PUBLIC_STATES: ReadonlySet<UpstreamState> = new Set(["issue-open", "pr-open", "merged", "released", "fixed-by-others", "declined", "closed"]);

/**
 * This function gives each package of `packages` that the public rig cannot examine with the probe of the class
 * `classId`. A class that is not a security class gives no problem.
 */
export function publicRunProblems(catalog: Catalog, classId: string, packages: readonly string[]): string[] {
  const bugClass = catalog.classes.find((one) => one.id === classId);
  if (bugClass === undefined) return [`The catalog has no class ${classId}.`];
  if (bugClass.security !== "yes") return [];
  const ofClass = new Set(catalog.findingClasses.filter((one) => one.class === classId).map((one) => one.finding));
  const isPublic = (finding: string): boolean => catalog.upstream.some((row) => row.finding === finding && PUBLIC_STATES.has(row.state));
  return [...new Set(packages)]
    .filter((name) => !catalog.findings.some((finding) => finding.package === name && ofClass.has(finding.id) && isPublic(finding.id)))
    .map((name) => `${name}: ${classId} is a security class, and the package has no public finding of it. Its runs go to wirelab-held.`);
}
