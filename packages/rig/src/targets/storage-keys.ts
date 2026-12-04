/**
 * The targets of C038: two different keys that map to one storage key. Each case writes the uploads of two fingerprints
 * to the URL storage of a client. It then finds the uploads of one fingerprint, and gives the fingerprint of each upload
 * that the search found.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as base from "tus-js-client";
import { FileUrlStorage as NextFileUrlStorage } from "tus-js-client-5/node/FileUrlStorage";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 5_000;

/** The part of the API of a URL storage that the cases use. */
interface UrlStorage {
  addUpload(fingerprint: string, upload: { readonly uploadUrl: string }): Promise<string | undefined>;
  findUploadsByFingerprint(fingerprint: string): Promise<readonly { readonly urlStorageKey?: string }[]>;
}

/**
 * The `FileUrlStorage` of the release 4.3.1. The Node.js entry exports it, but the types of the release do not declare it.
 */
const BaseFileUrlStorage = (base as unknown as { readonly FileUrlStorage: new (path: string) => UrlStorage }).FileUrlStorage;

/** The pair of fingerprints of the cases: a key and a longer key with the same prefix. */
const SHORT = "photo-1";
const LONG = "photo-12";

/**
 * This function gives the fingerprint in the storage key `key`. A key of the URL storage of `tus-js-client` has the form
 * `tus::<fingerprint>::<id>`.
 */
export function fingerprintOf(key: string | undefined): string {
  const match = /^tus::(.*)::\d+$/.exec(key ?? "");
  return match?.[1] ?? `a key of an unknown form: ${key ?? "none"}`;
}

/**
 * This function writes one upload for each fingerprint of the pair to a new storage file of the temp folder. It finds the
 * uploads of `find`, and gives the fingerprint of each upload that it found, in sorted order. Then it removes the folder.
 */
async function foundFingerprints(storage: (path: string) => UrlStorage, find: string): Promise<readonly string[]> {
  const folder = mkdtempSync(join(tmpdir(), "wirelab-c038-"));
  try {
    const one = storage(join(folder, "uploads.json"));
    await one.addUpload(SHORT, { uploadUrl: "http://peer.invalid/files/1" });
    await one.addUpload(LONG, { uploadUrl: "http://peer.invalid/files/12" });
    const found = await one.findUploadsByFingerprint(find);
    return found.map((upload) => `found ${fingerprintOf(upload.urlStorageKey)}`).sort();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * This function gives the two cases of a URL storage. The search for the longer key is the control, because no other key
 * starts with it. The search for the shorter key also matches the longer key when the search uses only a prefix.
 */
function storageCases(storage: (path: string) => UrlStorage): ValueCase[] {
  const pairCase = (find: string, what: string, control: boolean): ValueCase => ({
    dims: { pair: "a key and a longer key with the same prefix", store: "url storage" },
    detail: `url storage | a key and a longer key with the same prefix | ${what}`,
    ...(control ? { control: true } : {}),
    expected: [`found ${find}`],
    run: () => outcomeOf(() => foundFingerprints(storage, find), LIMIT_MS),
  });
  return [pairCase(LONG, "find the longer key", true), pairCase(SHORT, "find the shorter key", false)];
}

/** The target `tus-js-client/url-storage`: the `FileUrlStorage` of the release 4.3.1 on Node.js. */
export const tusUrlStorageTarget: ValueTarget = {
  id: "tus-js-client/url-storage",
  package: "tus-js-client",
  version: "4.3.1",
  cases: storageCases((path) => new BaseFileUrlStorage(path)),
};

/** The target `tus-js-client-next/url-storage`: the `FileUrlStorage` of the next major release 5.0.0-pre3 on Node.js. */
export const tusNextUrlStorageTarget: ValueTarget = {
  id: "tus-js-client-next/url-storage",
  package: "tus-js-client",
  version: "5.0.0-pre3",
  cases: storageCases((path) => new NextFileUrlStorage(path) as UrlStorage),
};

/** The targets of C038, in the order of the report. */
export const storageKeyTargets: readonly ValueTarget[] = [tusUrlStorageTarget, tusNextUrlStorageTarget];
