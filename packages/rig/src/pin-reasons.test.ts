import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseVers, versContains } from "@mark1russell7/package-id";
import { lockClosure, packageKey, parsePnpmLock, type PnpmLock } from "@mark1russell7/package-id/lockfile";
import { describe, expect, it } from "vitest";

/**
 * The gate of the old copies of `ws`. Each advisory of `ws` has its versions in `ADVISORIES`. Some clients under test ask for an
 * old `ws`, `ws` itself is under test, and the repros hold the versions of their recorded output. These pins stay on purpose. The
 * field `pinReasons` of the manifest gives the reason of each such pin. GitHub has one alert for all copies of the lockfile, so after
 * its dismissal only this gate sees a new copy.
 */

/** The folder of the repository. */
const root = fileURLToPath(new URL("../../../", import.meta.url));

/** The advisories of `ws`, each with the versions that have it: each line of `ws` has its own fixed version. A reason names each advisory of its pin. */
const ADVISORIES: Readonly<Record<string, string>> = {
  "GHSA-37g9-w4hg-h9qr": "vers:npm/<5.2.8|>=6.0.0|<6.2.7|>=7.0.0|<7.5.14|>=8.0.0|<8.23.0",
  "GHSA-rx28-c24h-x234": "vers:npm/<5.2.9|>=6.0.0|<6.2.8|>=7.0.0|<7.5.15|>=8.0.0|<8.23.2",
  "GHSA-w7p6-25gg-jppr": "vers:npm/>=5.0.0|<5.2.9|>=6.0.0|<6.2.8|>=7.0.0|<7.5.15|>=8.0.0|<8.23.2",
  "GHSA-25qv-j4h4-x525": "vers:npm/>=2.0.0|<5.2.10|>=6.0.0|<6.2.9|>=7.0.0|<7.5.16|>=8.0.0|<8.23.4",
  "GHSA-8862-65x6-997w": "vers:npm/>=2.0.0|<5.2.10|>=6.0.0|<6.2.9|>=7.0.0|<7.5.16|>=8.0.0|<8.23.4",
};

/** This function tells if `version` of `ws` has the advisory. A text that is no plain version, for example a URL, counts as old. */
function hasAdvisory(version: string, advisory: string): boolean {
  return versContains(parseVers(ADVISORIES[advisory]!)!, version) !== false;
}

/** This function tells if a key of the lockfile is a `ws` with the advisory. */
function isOldWs(key: string, advisory: string): boolean {
  const name = "ws@";
  const plain = packageKey(key);
  return plain.startsWith(name) && hasAdvisory(plain.slice(name.length), advisory);
}

/** This function tells if a package of the lockfile asks for `ws` as a peer. The fingerprint of a package has its entry as JSON. */
function asksForPeerWs(lock: PnpmLock, key: string): boolean {
  const { meta } = JSON.parse(lock.packages.get(key)?.fingerprint ?? "{}") as { meta?: { peerDependencies?: Readonly<Record<string, string>> } | null };
  return meta?.peerDependencies?.["ws"] !== undefined;
}

/**
 * The oldest `ws` that an install of a repro gets from each client with a pin of an old `ws`. The repros are not in the lockfile.
 * `engine.io-client` asks for `~8.21.0`, and `ethers` and `viem` ask for `8.21.0`. The other clients ask for a range that a fixed `ws` satisfies.
 */
const WS_OF_REPRO_CLIENT: Readonly<Record<string, string>> = {
  "engine.io-client@6.6.8": "8.21.0",
  "ethers@6.17.0": "8.21.0",
  "viem@2.58.0": "8.21.0",
  "viem@2.58.4": "8.21.0",
};

/** The names of the clients of `WS_OF_REPRO_CLIENT`. */
const REPRO_CLIENTS = new Set(Object.keys(WS_OF_REPRO_CLIENT).map((client) => client.slice(0, client.lastIndexOf("@"))));

/** This function gives each repro and the pins of its manifest. */
function reproPins(): { repro: string; name: string; pin: string }[] {
  const manifests = globSync("repros/**/package.json", { cwd: root, exclude: (name) => name.includes("node_modules") });
  return manifests.flatMap((file) => {
    const { dependencies, devDependencies } = JSON.parse(readFileSync(`${root}${file}`, "utf8")) as Manifest;
    const repro = file.replaceAll("\\", "/").replace(/\/package\.json$/, "");
    return Object.entries({ ...devDependencies, ...dependencies }).map(([name, pin]) => ({ repro, name, pin }));
  });
}

/**
 * This function gives each direct dependency that brings a `ws` with the advisory, as `<importer> > <name>@<version>`. An importer
 * can pin an old `ws` itself. A package that takes that copy as its peer has the reason of the pin. A package that asks for an old
 * `ws` in its own dependencies needs its own reason, also when it gets the same copy.
 */
function bringersOfOldWs(lock: PnpmLock, advisory: string): string[] {
  // The closure of one package is the closure of an importer that has only that package.
  const closureOf = (key: string): ReadonlySet<string> =>
    lockClosure({ ...lock, importers: new Map([["one", { path: "one", packages: [key], links: [], fingerprint: "" }]]) }, ["one"]).packages;
  return [...lock.importers.values()].flatMap(({ path, packages }) => {
    const own = packages.find((key) => packageKey(key).startsWith("ws@"));
    const brings = (key: string): boolean => (lock.packages.get(key)?.dependencies ?? []).some((found) => isOldWs(found, advisory) && !(found === own && asksForPeerWs(lock, key)));
    return packages
      .filter((key) => isOldWs(key, advisory) || [...closureOf(key)].some(brings))
      .map((key) => `${path} > ${packageKey(key)}`);
  });
}

/** The fields of a manifest that the gate reads. */
interface Manifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly pinReasons?: Readonly<Record<string, string>>;
}

/** This function gives each pin with a reason that names the advisory, as `<importer> > <name>@<version>`. */
function pinsWithReason(importers: Iterable<string>, advisory: string): string[] {
  return [...importers].flatMap((importer) => {
    const manifest = JSON.parse(readFileSync(`${root}${importer}/package.json`, "utf8")) as Manifest;
    const pins: Readonly<Record<string, string>> = { ...manifest.devDependencies, ...manifest.dependencies };
    return Object.entries(manifest.pinReasons ?? {})
      .filter(([, reason]) => reason.includes(advisory))
      .map(([name]) => {
        const pin = pins[name] ?? "no pin";
        // The pin of an npm alias names its package: `npm:viem@2.58.1`.
        return `${importer} > ${pin.startsWith("npm:") ? pin.slice("npm:".length) : `${name}@${pin}`}`;
      });
  });
}

describe("the old copies of ws", () => {
  it.each(Object.keys(ADVISORIES))("with %s come only from pins with a reason, and each reason has its old copy", (advisory) => {
    const lock = parsePnpmLock(readFileSync(`${root}pnpm-lock.yaml`, "utf8"));
    // A name on the left only is a new way to an old ws: take a fixed version. A name on the right only is a reason with no use: remove it.
    expect(bringersOfOldWs(lock, advisory).toSorted()).toEqual(pinsWithReason(lock.importers.keys(), advisory).toSorted());
  });

  it.each(Object.keys(ADVISORIES))("with %s in a repro have a reason next to the pin", (advisory) => {
    const pins = reproPins();
    const old = pins.filter(({ name, pin }) => {
      const version = name === "ws" ? pin : WS_OF_REPRO_CLIENT[`${name}@${pin}`];
      return version !== undefined && hasAdvisory(version, advisory);
    });
    const withReason = pinsWithReason(new Set(pins.map(({ repro }) => repro)), advisory);
    expect(old.map(({ repro, name, pin }) => `${repro} > ${name}@${pin}`).toSorted()).toEqual(withReason.toSorted());
  });

  it("have a known version for each client of the repros that pins an old ws", () => {
    // A new version of one of these clients needs its row: read the range of its ws in the npm registry.
    const unknown = reproPins().filter(({ name, pin }) => REPRO_CLIENTS.has(name) && WS_OF_REPRO_CLIENT[`${name}@${pin}`] === undefined);
    expect(unknown).toEqual([]);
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
    expect(bringersOfOldWs(lock, "GHSA-37g9-w4hg-h9qr").toSorted()).toEqual([
      "packages/a > deep@2.0.0",
      "packages/a > direct@1.0.0",
      "packages/a > loop@1.0.0",
      "packages/a > seven@1.0.0",
      "packages/a > url@1.0.0",
      "packages/a > ws@8.21.0",
    ]);
  });

  it("have the reason of the pin of ws when a package takes that pin as its peer", () => {
    // The package other brings a second old ws, and same asks for the same ws with no peer. So each one needs its own reason.
    const lock = parsePnpmLock(`lockfileVersion: '9.0'
importers:
  packages/b:
    dependencies:
      peer: { specifier: 1.0.0, version: 1.0.0(ws@8.21.0) }
      other: { specifier: 1.0.0, version: 1.0.0 }
      same: { specifier: 1.0.0, version: 1.0.0 }
      ws: { specifier: 8.21.0, version: 8.21.0 }
packages:
  peer@1.0.0: { peerDependencies: { ws: ^8 } }
snapshots:
  peer@1.0.0(ws@8.21.0): { dependencies: { ws: 8.21.0 } }
  other@1.0.0: { dependencies: { ws: 8.22.0 } }
  same@1.0.0: { dependencies: { ws: 8.21.0 } }
  ws@8.21.0: {}
  ws@8.22.0: {}
`);
    expect(bringersOfOldWs(lock, "GHSA-37g9-w4hg-h9qr").toSorted()).toEqual(["packages/b > other@1.0.0", "packages/b > same@1.0.0", "packages/b > ws@8.21.0"]);
  });
});
