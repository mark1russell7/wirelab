import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

/**
 * The gate of the old copies of `ws`. `ws` from 8.0.0 to 8.22 has the advisory GHSA-37g9-w4hg-h9qr, and 8.23.0 has the fix.
 * Some clients under test ask for an old `ws`, and their pins stay on purpose. The field `pinReasons` of the manifest gives the
 * reason of each such pin. GitHub has one alert for all copies of the lockfile, so after its dismissal only this gate sees a new copy.
 */

/** The folder of the repository. */
const root = fileURLToPath(new URL("../../../", import.meta.url));

/** The advisory of the old `ws`. Each reason names it. */
const ADVISORY = "GHSA-37g9-w4hg-h9qr";

/** The dependencies of one package of the lockfile: the name, and the version with its peers. */
type Versions = Readonly<Record<string, string>>;

/** One importer of the lockfile: its direct dependencies by field. */
type Importer = Readonly<Partial<Record<"dependencies" | "devDependencies" | "optionalDependencies", Readonly<Record<string, { readonly version: string }>>>>>;

/** The parts of the lockfile that the gate reads. */
interface Lockfile {
  readonly importers: Readonly<Record<string, Importer>>;
  readonly snapshots: Readonly<Record<string, { readonly dependencies?: Versions; readonly optionalDependencies?: Versions } | null>>;
}

/** This function tells if a key of the lockfile is a `ws` with the advisory. */
function isOldWs(key: string): boolean {
  const [, major, minor] = /^ws@(\d+)\.(\d+)\./.exec(key) ?? [];
  return major === "8" && Number(minor) < 23;
}

/** This function gives the key of a dependency in `snapshots`. The version of an npm alias is a key already. */
const keyOf = (name: string, version: string, snapshots: Lockfile["snapshots"]): string => (version in snapshots ? version : `${name}@${version}`);

/** This function gives each direct dependency, as `<importer> > <name>`, that brings an old `ws`. */
function bringersOfOldWs(lockfile: Lockfile): string[] {
  // Each walk has its own set of seen keys. An answer that two walks share is wrong for a key of a cycle.
  const brings = (start: string): boolean => {
    const seen = new Set([start]);
    for (const key of seen) {
      if (isOldWs(key)) return true;
      const { dependencies, optionalDependencies } = lockfile.snapshots[key] ?? {};
      for (const [name, version] of Object.entries({ ...dependencies, ...optionalDependencies })) seen.add(keyOf(name, version, lockfile.snapshots));
    }
    return false;
  };
  return Object.entries(lockfile.importers).flatMap(([importer, fields]) =>
    Object.entries({ ...fields.dependencies, ...fields.devDependencies, ...fields.optionalDependencies })
      .filter(([name, { version }]) => brings(keyOf(name, version, lockfile.snapshots)))
      .map(([name]) => `${importer} > ${name}`),
  );
}

/** This function gives each pin with a reason that names the advisory, as `<importer> > <name>`. */
function pinsWithReason(importers: readonly string[]): string[] {
  return importers.flatMap((importer) => {
    const manifest = JSON.parse(readFileSync(`${root}${importer}/package.json`, "utf8")) as { pinReasons?: Record<string, string> };
    return Object.entries(manifest.pinReasons ?? {})
      .filter(([, reason]) => reason.includes(ADVISORY))
      .map(([name]) => `${importer} > ${name}`);
  });
}

describe("the old copies of ws", () => {
  // A lockfile of pnpm 12 has two documents: the package manager, then the workspace.
  const lockfile = parseAllDocuments(readFileSync(`${root}pnpm-lock.yaml`, "utf8")).at(-1)?.toJS() as Lockfile;

  it("come only from pins with a reason, and each reason has its old copy", () => {
    // A name on the left only is a new way to an old ws: take a fixed version. A name on the right only is a reason with no use: remove it.
    expect(bringersOfOldWs(lockfile).toSorted()).toEqual(pinsWithReason(Object.keys(lockfile.importers)).toSorted());
  });

  it("are found through each path of a lockfile", () => {
    const importers = {
      "packages/a": { dependencies: { direct: { version: "1.0.0" }, alias: { version: "deep@2.0.0" }, loop: { version: "1.0.0" }, fixed: { version: "3.0.0" } }, devDependencies: { ws: { version: "8.21.0" } } },
    };
    const snapshots = {
      "direct@1.0.0": { dependencies: { ws: "8.22.9(bufferutil@4.3.0)" } },
      // The two packages of the cycle ask for each other, and only the first one asks for an old ws.
      "deep@2.0.0": { dependencies: { loop: "1.0.0" }, optionalDependencies: { ws: "8.0.0" } },
      "loop@1.0.0": { dependencies: { deep: "2.0.0" } },
      "fixed@3.0.0": { dependencies: { ws: "8.23.0" }, optionalDependencies: { old: "1.0.0" } },
      "old@1.0.0": { dependencies: { ws: "7.5.16" } },
    };
    expect(bringersOfOldWs({ importers, snapshots })).toEqual(["packages/a > direct", "packages/a > alias", "packages/a > loop", "packages/a > ws"]);
  });
});
