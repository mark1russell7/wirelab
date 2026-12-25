/**
 * The helpers of the sweep targets. A sweep gives one case of a class to each client of a table: `http-callers.ts` has
 * the HTTP clients, and `socket-callers.ts` has the socket clients. A module of sweeps gives the cases, and this
 * module makes the value targets from them.
 */
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { outcomeOf } from "../outcome.ts";
import { PHOENIX } from "./phoenix.ts";
import { readManifest, rigPackageDir } from "./strict-layouts.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 8_000;

/** The entry of the GraphQL suite. The suite installs `@apollo/client`, and the rig does not. */
export const suiteEntry: string = createRequire(import.meta.url).resolve("@wirelab/suite-graphql-http");

/** This function gives the version of the package `name` that a sweep runs. */
export function sweptVersion(name: string): string {
  if (name === PHOENIX.package) return PHOENIX.version;
  if (name === "@apollo/client") return readManifest(dirname(createRequire(suiteEntry).resolve("@apollo/client/package.json"))).version;
  return readManifest(rigPackageDir(name)).version;
}

/** The input of one case of a sweep. */
export interface SweepCase {
  /** The values of the dimensions of the class. */
  readonly dims?: Readonly<Record<string, string>>;
  readonly detail: string;
  /** The case is a control: a correct client and a faulty client give the same values. */
  readonly control?: boolean;
  readonly expected: readonly string[];
  /** This function makes the call and gives the values. A throw is an error of the case. */
  readonly call: () => Promise<readonly string[]>;
}

/** This function gives the target `topic` of the package `name`. */
export function sweepTarget(name: string, topic: string, cases: readonly SweepCase[]): ValueTarget {
  return {
    id: `${name}/${topic}`,
    package: name,
    version: sweptVersion(name),
    cases: cases.map(
      ({ dims = {}, detail, control = false, expected, call }): ValueCase => ({ dims, detail, ...(control ? { control } : {}), expected, run: () => outcomeOf(call, LIMIT_MS) }),
    ),
  };
}

/** This function gives the text of a value: its JSON text, or `undefined` for a missing value. */
export const jsonText = (value: unknown): string => JSON.stringify(value) ?? "undefined";

/** This function gives the name of a falsy value in the catalog. */
export const falsyName = (value: "" | 0 | false | null): string => (value === "" ? "''" : String(value));
