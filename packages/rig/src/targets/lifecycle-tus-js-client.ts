/**
 * The lifecycle targets of `tus-js-client`, on the release of the rig (4.3.1) and on the next major release
 * (5.0.0-pre3). The peer is a small tus server. Each upload that the peer made and did not delete is one session. The peer
 * holds each PATCH request open, so an upload that runs stays open. F0190 is the known instance, on the two releases.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import * as base from "tus-js-client";
import * as next from "tus-js-client-5";
import { openOrClean, untilOpen } from "./held-peer.ts";
import type { LifecycleCell, LifecycleDriver, LifecycleObservation, LifecycleState, LifecycleTarget } from "./target.ts";

/** The bytes of each upload. */
const BODY = Buffer.from("wirelab upload body");

/** A tus peer: its uploads and its open requests. */
interface Peer {
  readonly endpoint: string;
  readonly uploads: Set<string>;
  readonly open: Set<IncomingMessage>;
  /** This function ends each connection and the listener of the peer. */
  close(): Promise<void>;
}

/** The number of uploads that the peers made. Each upload gets its own path. */
let made = 0;

/** The headers of each reply of the peer. */
const HEADERS = { "Tus-Resumable": "1.0.0" };

/** This function answers one request of the tus protocol 1.0.0. It holds each PATCH request open. */
function answer(peer: Peer, request: IncomingMessage, response: ServerResponse): void {
  const path = request.url ?? "/";
  peer.open.add(request);
  response.on("close", () => peer.open.delete(request));
  if (request.method === "POST") {
    made += 1;
    const location = `/files/${String(made)}`;
    peer.uploads.add(location);
    response.writeHead(201, { ...HEADERS, Location: location }).end();
  } else if (!peer.uploads.has(path)) {
    response.writeHead(404, HEADERS).end();
  } else if (request.method === "HEAD") {
    response.writeHead(200, { ...HEADERS, "Upload-Offset": "0", "Upload-Length": String(BODY.length), "Cache-Control": "no-store" }).end();
  } else if (request.method === "DELETE") {
    peer.uploads.delete(path);
    response.writeHead(204, HEADERS).end();
  } else if (request.method === "PATCH") {
    request.resume();
  } else {
    response.writeHead(405, HEADERS).end();
  }
}

/** This function starts a tus peer on a free port. */
async function startPeer(): Promise<Peer> {
  const uploads = new Set<string>();
  const open = new Set<IncomingMessage>();
  const server = createServer((request, response) => answer(peer, request, response));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const peer: Peer = {
    endpoint: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/files/`,
    uploads,
    open,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  return peer;
}

/** The state of an upload from the open requests of the peer: open during a PATCH, connecting during a POST or a HEAD. */
function stateOf(peer: Peer): LifecycleState {
  const methods = [...peer.open].map((request) => request.method);
  return methods.includes("PATCH") ? "open" : methods.some((method) => method === "POST" || method === "HEAD") ? "connecting" : "closed";
}

/** This function gives the observation of `peer`. */
const observationOf = (peer: Peer): LifecycleObservation => ({ state: stateOf(peer), peerSessions: peer.uploads.size });

/** The releases of the targets. */
type Release = "base" | "next";

/** The minimal interface of an upload of each release. */
interface Upload {
  start(): void;
  abort(shouldTerminate?: boolean): Promise<void>;
}

/** This function makes an upload of `release` to `peer`. Its fingerprint resolves after one turn, as in the browser. */
function uploadOf(release: Release, peer: Peer): Upload {
  const options = {
    endpoint: peer.endpoint,
    retryDelays: [],
    storeFingerprintForResuming: false,
    fingerprint: () => Promise.resolve("wirelab-fingerprint"),
    onError: () => undefined,
  };
  return release === "base" ? new base.Upload(BODY, options) : new next.Upload(BODY, options as unknown as next.UploadOptions);
}

/** This function makes an abort that also deletes the upload on the peer. A rejection of the termination is not part of the observation. */
const abortOf = (upload: Upload): void => void upload.abort(true).catch(() => undefined);

/** The cells of each target. */
const CELLS: readonly LifecycleCell[] = [
  { call: "abort", phase: "open", control: true, detail: "abort(true) while a PATCH request waits for its reply" },
  { call: "abort", phase: "connecting", detail: "abort(true) after start(), before the first request" },
];

/** This function starts one cell on `release`. */
async function runCell(release: Release, cell: LifecycleCell): Promise<LifecycleObservation> {
  const peer = await startPeer();
  const upload = uploadOf(release, peer);
  try {
    upload.start();
    if (cell.phase === "open") await untilOpen(() => stateOf(peer) === "open", 3_000, "The upload");
    abortOf(upload);
    await delay(500);
    return observationOf(peer);
  } finally {
    abortOf(upload);
    await peer.close();
  }
}

/** This function opens an upload of `release` whose PATCH request waits, and gives its driver. */
async function openDriver(release: Release): Promise<LifecycleDriver> {
  const peer = await startPeer();
  const upload = uploadOf(release, peer);
  upload.start();
  await openOrClean(
    () => untilOpen(() => stateOf(peer) === "open", 3_000, "The upload"),
    async () => {
      abortOf(upload);
      await peer.close();
    },
  );
  return {
    call: () => abortOf(upload),
    observe: () => observationOf(peer),
    dispose: async () => {
      abortOf(upload);
      await delay(50);
      await peer.close();
    },
  };
}

/** This function gives the lifecycle target of `release`. */
const targetOf = (release: Release, id: string, version: string): LifecycleTarget => ({
  id,
  package: "tus-js-client",
  version,
  cells: CELLS,
  run: (cell) => runCell(release, cell),
  sequence: {
    calls: ["abort"],
    detail: "abort(true) of an upload whose PATCH request waits. A start() after abort(true) is not in the sequences: the docs give no result for it.",
    open: () => openDriver(release),
  },
});

/** The lifecycle target of `tus-js-client` 4.3.1. */
export const tusLifecycleTarget: LifecycleTarget = targetOf("base", "tus-js-client/upload", "4.3.1");

/** The lifecycle target of `tus-js-client` 5.0.0-pre3. */
export const tusNextLifecycleTarget: LifecycleTarget = targetOf("next", "tus-js-client-next/upload", "5.0.0-pre3");
