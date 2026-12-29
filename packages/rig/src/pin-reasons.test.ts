import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseVers, versContains } from "@mark1russell7/package-id";
import { lockClosure, packageKey, parsePnpmLock, type PnpmLock } from "@mark1russell7/package-id/lockfile";
import { describe, expect, it } from "vitest";

/**
 * The gate of the old copies of `ws`. The advisory GHSA-37g9-w4hg-h9qr is for `ws` 8 below 8.23.0, and for the older lines below their fix.
 * Some clients under test ask for an old `ws`, and their pins stay on purpose. The field `pinReasons` of the manifest gives the
 * reason of each such pin. GitHub has one alert for all copies of the lockfile, so after its dismissal only this gate sees a new copy.
 */

/** The folder of the repository. */
const root = fileURLToPath(new URL("../../../", import.meta.url));

/** The advisory of the old `ws`. Each reason names it. */
const ADVISORY = "GHSA-37g9-w4hg-h9qr";

/** The versions of `ws` with the advisory: each line has its own fixed version. */
const OLD_WS = parseVers("vers:npm/<5.2.8|>=6.0.0|<6.2.7|>=7.0.0|<7.5.14|>=8.0.0|<8.23.0")!;

/** This function tells if a key of the lockfile is a `ws` with the advisory. A `ws` with no plain version, for example from a URL, counts as old. */
function isOldWs(key: string): boolean {
  const name = "ws@";
  const plain = packageKey(key);
  return plain.startsWith(name) && versContains(OLD_WS, plain.slice(name.length)) !== false;
}

/** This function gives each direct dependency that brings an old `ws`, as `<importer> > <name>@<version>`. */
function bringersOfOldWs(lock: PnpmLock): string[] {
  // The closure of one package is the closure of an importer that has only that package.
  const closureOf = (key: string): ReadonlySet<string> =>
    lockClosure({ ...lock, importers: new Map([["one", { path: "one", packages: [key], links: [], fingerprint: "" }]]) }, ["one"]).packages;
  return [...lock.importers.values()].flatMap(({ path, packages }) =>
    packages.filter((key) => [...closureOf(key)].some(isOldWs)).map((key) => `${path} > ${packageKey(key)}`),
  );
}

/** The fields of a manifest that the gate reads. */
interface Manifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly pinReasons?: Readonly<Record<string, string>>;
}

/** This function gives each pin with a reason that names the advisory, as `<importer> > <name>@<version>`. */
function pinsWithReason(importers: Iterable<string>): string[] {
  return [...importers].flatMap((importer) => {
    const manifest = JSON.parse(readFileSync(`${root}${importer}/package.json`, "utf8")) as Manifest;
    const pins: Readonly<Record<string, string>> = { ...manifest.devDependencies, ...manifest.dependencies };
    return Object.entries(manifest.pinReasons ?? {})
      .filter(([, reason]) => reason.includes(ADVISORY))
      .map(([name]) => {
        const pin = pins[name] ?? "no pin";
        // The pin of an npm alias names its package: `npm:viem@2.58.1`.
        return `${importer} > ${pin.startsWith("npm:") ? pin.slice("npm:".length) : `${name}@${pin}`}`;
      });
  });
}

describe("the old copies of ws", () => {
  it("come only from pins with a reason, and each reason has its old copy", () => {
    const lock = parsePnpmLock(readFileSync(`${root}pnpm-lock.yaml`, "utf8"));
    // A name on the left only is a new way to an old ws: take a fixed version. A name on the right only is a reason with no use: remove it.
    expect(bringersOfOldWs(lock).toSorted()).toEqual(pinsWithReason(lock.importers.keys()).toSorted());
  });

  it("are found through each path of a lockfile", () => {
    // The packages deep and loop ask for each other, and only deep asks for an old ws.
    const lock = parsePnpmLock(`lockfileVersion: '9.0'
importers:
  packages/a:
    dependencies:
      direct: { specifier: 1.0.0, version: 1.0.0 }
      alias: { specifier: 'npm:deep@2.0.0', version: deep@2.0.0 }
      loop: { specifier: 1.0.0, version: 1.0.0 }
      fixed: { specifier: 3.0.0, version: 3.0.0 }
      url: { specifier: 1.0.0, version: 1.0.0 }
      seven: { specifier: 1.0.0, version: 1.0.0 }
    devDependencies:
      ws: { specifier: 8.21.0, version: 8.21.0 }
packages: {}
snapshots:
  direct@1.0.0: { dependencies: { ws: 8.22.9(bufferutil@4.3.0) } }
  deep@2.0.0: { dependencies: { loop: 1.0.0 }, optionalDependencies: { ws: 8.0.0 } }
  loop@1.0.0: { dependencies: { deep: 2.0.0 } }
  fixed@3.0.0: { dependencies: { ws: 8.23.0 }, optionalDependencies: { old: 1.0.0 } }
  old@1.0.0: { dependencies: { ws: 7.5.16 } }
  url@1.0.0: { dependencies: { ws: 'https://example.com/ws.tgz' } }
  seven@1.0.0: { dependencies: { ws: 7.5.13 } }
  ws@https://example.com/ws.tgz: {}
  ws@7.5.13: {}
  ws@7.5.16: {}
  ws@8.0.0: {}
  ws@8.21.0: {}
  ws@8.22.9(bufferutil@4.3.0): {}
  ws@8.23.0: {}
`);
    expect(bringersOfOldWs(lock).toSorted()).toEqual([
      "packages/a > deep@2.0.0",
      "packages/a > direct@1.0.0",
      "packages/a > loop@1.0.0",
      "packages/a > seven@1.0.0",
      "packages/a > url@1.0.0",
      "packages/a > ws@8.21.0",
    ]);
  });
});
