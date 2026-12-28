/**
 * The probe of C054: the published types accept what the runtime and the docs accept, and they give the runtime value.
 * Each case is a module that the docs or the runtime accept. The probe type-checks it with `tsc` and `skipLibCheck`
 * off, next to a runtime probe of the value when the case has one.
 */
import { errorMessage } from "@mark1russell7/text";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Verdict } from "../outcome.ts";
import { rigPackageDir } from "../targets/strict-layouts.ts";
import type { TypeCase, TypeTarget } from "../targets/target.ts";
import { caseProblems } from "./replies.ts";

/** The id of the class. */
export const CLASS_ID = "C054";

/** The folder of the rig package. The module resolution of each case starts in its `node_modules`. */
const RIG_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The `tsc` of the workspace. */
const TSC = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");

/** This function gives the TypeScript literal of a runtime value, or undefined when the value has no literal. */
export function literalOf(value: unknown): string | undefined {
  if (value === undefined) return "undefined";
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/** The result of the type check of one module: no error, or the errors of `tsc`, or a fault of the check itself. */
export type TypeCheck = { readonly kind: "compiles" } | { readonly kind: "errors"; readonly errors: readonly string[] } | { readonly kind: "broken"; readonly text: string };

/** This function gives the compiler options of a case. `skipLibCheck` is off, so the check reads the types of each package. */
export function compilerOptions(one: Pick<TypeCase, "lib" | "resolution" | "types">): Record<string, unknown> {
  const bundler = one.resolution === "bundler";
  return {
    target: "es2023",
    lib: one.lib ?? ["es2023", "dom"],
    module: bundler ? "preserve" : "nodenext",
    moduleResolution: bundler ? "bundler" : "nodenext",
    types: one.types ?? [],
    strict: true,
    noEmit: true,
    skipLibCheck: false,
  };
}

/**
 * This function type-checks `source` with the options of `one`. The module is in a new folder under
 * `node_modules/.cache` of the rig, and the function removes the folder after the check.
 */
export function checkTypes(source: string, one: Pick<TypeCase, "lib" | "link" | "resolution" | "types">): TypeCheck {
  const cache = join(RIG_ROOT, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  const folder = mkdtempSync(join(cache, "c054-"));
  try {
    writeFileSync(join(folder, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
    writeFileSync(join(folder, "case.ts"), source);
    if (one.link !== undefined) {
      const link = join(folder, "node_modules", one.link);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(rigPackageDir(one.link), link, "junction");
    }
    writeFileSync(join(folder, "tsconfig.json"), `${JSON.stringify({ compilerOptions: compilerOptions(one), files: ["case.ts"] })}\n`);
    const done = spawnSync(process.execPath, [TSC, "-p", join(folder, "tsconfig.json"), "--pretty", "false"], { encoding: "utf8", timeout: 60_000 });
    // The paths of `tsc` are relative to the rig. The name of the case folder is random, so the text drops it.
    const text = `${done.stdout}${done.stderr}`.replaceAll(folder, ".").replaceAll(/node_modules[\\/]\.cache[\\/]c054-[^\\/]+[\\/]/g, "");
    const errors = text.split("\n").filter((line) => /error TS\d+/.test(line));
    // An error of the options (TS5xxx and TS6xxx) or a check with no error text is a fault of the check, not of the types.
    if (done.status === 0 && errors.length === 0) return { kind: "compiles" };
    if (errors.length === 0 || errors.some((line) => /error TS[56]\d{3}/.test(line))) return { kind: "broken", text: text.trim() || `status ${String(done.status)}` };
    return { kind: "errors", errors };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The result of one case. */
export interface TypeResult {
  readonly class: string;
  readonly target: string;
  readonly package: string;
  readonly version: string;
  readonly detail: string;
  readonly control: boolean;
  readonly expected: string;
  readonly verdict: Verdict;
  readonly outcome: string;
}

/** This function gives each problem of the cases of `targets`: a value outside the catalog. */
export function typeCaseProblems(targets: readonly TypeTarget[]): string[] {
  const cases = targets.flatMap((target) => target.cases.map((one) => ({ class: CLASS_ID, target: target.id, dims: { fault: one.fault } })));
  return caseProblems(
    cases,
    targets.map((target) => target.id),
  );
}

/** This function starts the runtime probe of `one` and gives the literal of its value, or the text of its fault. */
async function observedLiteral(one: TypeCase): Promise<{ readonly literal: string } | { readonly fault: string }> {
  if (one.observe === undefined) return { literal: "undefined" };
  try {
    const value = await one.observe();
    const literal = literalOf(value);
    return literal === undefined ? { fault: `the runtime value has no literal: ${typeof value}` } : { literal };
  } catch (error) {
    return { fault: `the runtime probe failed: ${errorMessage(error)}` };
  }
}

/** This function gives the text of the errors of a check: each error, or the first `limit` errors and the count of the others. */
export function errorsText(errors: readonly string[], limit: number = errors.length): string {
  return [...errors.slice(0, limit), ...(errors.length > limit ? [`${String(errors.length - limit)} more`] : [])].join(" | ");
}

/**
 * This function checks each case of each target, one case at a time, and gives each result. The outcome of a fail has
 * each error of `tsc`, or only the first `limit` errors with the count of the others.
 */
export async function runTypeProbe(targets: readonly TypeTarget[], limit?: number): Promise<TypeResult[]> {
  const results: TypeResult[] = [];
  for (const target of targets) {
    for (const one of target.cases) {
      const base = { class: CLASS_ID, target: target.id, package: target.package, version: target.version, detail: one.detail, control: one.control === true, expected: "the module compiles" };
      const observed = await observedLiteral(one);
      if ("fault" in observed) {
        results.push({ ...base, verdict: "inconclusive", outcome: observed.fault });
        continue;
      }
      const check = checkTypes(one.source(observed.literal), one);
      const runtime = one.observe === undefined ? "" : `the runtime gives ${observed.literal}: `;
      if (check.kind === "compiles") results.push({ ...base, verdict: "pass", outcome: `${runtime}the module compiles` });
      else if (check.kind === "errors") results.push({ ...base, verdict: "fail", outcome: `${runtime}${errorsText(check.errors, limit)}` });
      else results.push({ ...base, verdict: "inconclusive", outcome: `the check failed: ${check.text}` });
    }
  }
  return results;
}
