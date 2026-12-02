/**
 * The scenarios of C008 for the URL storage of `tus-js-client`. They start on the release of the rig (4.3.1) and on
 * the next major release (5.0.0-pre3), which has the fix. The peer is a small tus server. The URL storage of the client resolves or
 * rejects. The documented outcome is a call of `onSuccess` or of `onError`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import * as base from "tus-js-client";
import * as next from "tus-js-client-5";
import { errorMessage } from "@mark1russell7/text";
import { settleWithin, startHttpPeer } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The bytes of each upload. */
const BODY = Buffer.from("wirelab upload body");

/** The path of an upload that a creation request makes. The peer gives each partial upload its own path. */
let created = 0;

/** This function answers one request of the tus protocol 1.0.0. It keeps the offset of each upload in `offsets`. */
function answer(offsets: Map<string, number>, request: IncomingMessage, response: ServerResponse): void {
  const path = request.url ?? "/";
  const headers: Record<string, string> = { "Tus-Resumable": "1.0.0", "Access-Control-Expose-Headers": "Location, Upload-Offset, Upload-Length" };
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    if (request.method === "POST") {
      created += 1;
      const location = `/files/${String(created)}`;
      offsets.set(location, 0);
      response.writeHead(201, { ...headers, Location: location }).end();
    } else if (request.method === "HEAD") {
      offsets.set(path, offsets.get(path) ?? 0);
      response.writeHead(200, { ...headers, "Upload-Offset": String(offsets.get(path)), "Upload-Length": String(BODY.length), "Cache-Control": "no-store" }).end();
    } else if (request.method === "PATCH") {
      const offset = (offsets.get(path) ?? 0) + Buffer.concat(chunks).length;
      offsets.set(path, offset);
      response.writeHead(204, { ...headers, "Upload-Offset": String(offset) }).end();
    } else {
      response.writeHead(405, headers).end();
    }
  });
}

/** The ways in which an upload starts: a creation request, a resume of a known URL, or two partial uploads. */
type Start = "create" | "resume" | "parallel";

/** This function gives a URL storage whose `addUpload` resolves, or rejects when `fails` is true. */
function urlStorage(fails: boolean): base.UrlStorage {
  return {
    findAllUploads: () => Promise.resolve([]),
    findUploadsByFingerprint: () => Promise.resolve([]),
    removeUpload: () => Promise.resolve(),
    addUpload: () => (fails ? Promise.reject(new Error("the URL storage is full")) : Promise.resolve("wirelab-key")),
  };
}

/**
 * This function starts an upload of the release `release` that starts by `start`, with a URL storage that rejects when
 * `fails` is true. It gives the first call of `onSuccess` or `onError`.
 */
async function upload(release: "base" | "next", start: Start, fails: boolean): Promise<EscapeOutcome> {
  const offsets = new Map<string, number>();
  const port = await startHttpPeer((request, response) => answer(offsets, request, response));
  const endpoint = `http://127.0.0.1:${String(port)}/files/`;
  return settleWithin(3_000, (settle) => {
    const options = {
      endpoint,
      uploadUrl: start === "resume" ? `${endpoint}known` : null,
      parallelUploads: start === "parallel" ? 2 : 1,
      retryDelays: [],
      fingerprint: () => Promise.resolve("wirelab-fingerprint"),
      urlStorage: urlStorage(fails),
      onSuccess: () => settle("onSuccess"),
      onError: (error: unknown) => settle(`onError: ${errorMessage(error).split("\n")[0] ?? ""}`),
    };
    const one = release === "base" ? new base.Upload(BODY, options) : new next.Upload(BODY, options as unknown as next.UploadOptions);
    one.start();
  });
}

/** The scenarios of the targets `tus-js-client/url-storage` and `tus-js-client-next/url-storage`. */
export const scenarios: EscapeScenarios = Object.fromEntries(
  (["base", "next"] as const).flatMap((release) =>
    (["create", "resume", "parallel"] as const).flatMap((start) => [
      [`${release}-${start}-saves`, () => upload(release, start, false)],
      [`${release}-${start}-storage-rejects`, () => upload(release, start, true)],
    ]),
  ),
);
