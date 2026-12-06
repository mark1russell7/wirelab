/**
 * The targets of C027: a value from the app is written raw into a delimited wire field. Each case gives one value to
 * a client, and a peer parses the request into its fields. A correct client escapes the value, so the peer reads the
 * fields that the app gave. A client that refuses the value with an error is also correct, because it sends no field.
 */
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import PartySocket from "partysocket";
import * as tus from "tus-js-client";
import * as tusNext from "tus-js-client-5";
import { WebSocket as WsClient } from "ws";
import { outcomeOf } from "../outcome.ts";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { openWsPeer } from "./escape-peer.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The time in milliseconds that the WebSocket peer waits for the first request of a client. */
const WINDOW_MS = 1_500;

/** The line of a case in which the peer got no request. */
export const NO_REQUEST = "no request";

/** The fixed id of each `partysocket` client. The client sends it as the query value `_pk`. */
const PARTY_ID = "wirelab";

/** This function gives the text of an encoded part of a URL, or a mark when the part is not valid percent-encoding. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return `not decodable ${part}`;
  }
}

/**
 * This function is the reference parser of a request target, as the peer reads it. It gives one line for each path
 * segment, decoded, and then one line for each query pair. The fragment is not part of a request target.
 */
export function requestFields(target: string): string[] {
  const url = new URL(target, "http://peer.invalid");
  return [
    ...url.pathname
      .split("/")
      .filter((part) => part !== "")
      .map((part) => `segment ${decoded(part)}`),
    ...[...url.searchParams].map(([key, value]) => `query ${key}=${value}`),
  ];
}

/** The names that the app gives to `partysocket`: a room, and a party or the default party `main`. */
export interface PartyNames {
  readonly room: string;
  readonly party?: string;
}

/** This function gives the lines of a correct client for `names`: the prefix, the party, the room and the id. */
export const partyReference = (names: PartyNames): string[] => ["segment parties", `segment ${names.party ?? "main"}`, `segment ${names.room}`, `query _pk=${PARTY_ID}`];

/**
 * This function starts a WebSocket peer and a `PartySocket` client of `partysocket` with `names`. The client uses the
 * `WebSocket` of `ws`, so each run has the same URL rules. The function gives the fields of the first request, or
 * `NO_REQUEST` when no request comes in `WINDOW_MS`.
 */
export async function partyLines(names: PartyNames): Promise<string[]> {
  const urls: string[] = [];
  let arrived: () => void = () => undefined;
  const arrival = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const peer = await openWsPeer((_socket, request) => {
    urls.push(request.url ?? "");
    arrived();
  });
  try {
    const client = new PartySocket({
      host: peer.authority,
      ...names,
      id: PARTY_ID,
      WebSocket: WsClient,
      maxRetries: 2,
      minReconnectionDelay: 10,
      maxReconnectionDelay: 10,
      connectionTimeout: 1_000,
    });
    try {
      await Promise.race([arrival, delay(WINDOW_MS)]);
    } finally {
      client.close();
    }
    const [first] = urls;
    return first === undefined ? [NO_REQUEST] : requestFields(first);
  } finally {
    await peer.close();
  }
}

/** This function makes one case of the target `partysocket/room-url`. A bad case names its bad value. */
function partyCase(names: PartyNames, bad?: "?" | "#"): ValueCase {
  const what = names.party === undefined ? `the app gives the room ${names.room}` : `the app gives the party ${names.party} and the room ${names.room}`;
  const field = "path segment";
  return {
    dims: bad === undefined ? { field } : { field, badValue: bad },
    detail: bad === undefined ? `${field} | ${what}` : `${field} | ${JSON.stringify(bad)} | ${what}`,
    ...(bad === undefined ? { control: true } : {}),
    expected: partyReference(names),
    run: () => outcomeOf(() => partyLines(names), LIMIT_MS),
  };
}

/**
 * The target `partysocket/room-url`. `partysocket` 1.3.0 writes the room and the party into the path of the URL with no
 * encoding. A `?` starts the query, so the peer reads a different room. A `#` starts a fragment, which `ws` refuses, so
 * the client retries and sends no request (F0050).
 */
export const partysocketRoomTarget: ValueTarget = {
  id: "partysocket/room-url",
  package: "partysocket",
  version: "1.3.0",
  cases: [
    partyCase({ room: "lobby" }),
    partyCase({ party: "chat", room: "lobby" }),
    partyCase({ room: "lobby?role=admin" }, "?"),
    partyCase({ room: "lobby#admin" }, "#"),
    partyCase({ party: "chat?role=admin", room: "lobby" }, "?"),
  ],
};

/**
 * This function is the reference parser of the header `Upload-Metadata` of the tus protocol 1.0.0. The pairs have commas
 * between them. A space separates the key and the Base64 value. Like `tusd`, it drops a pair with an empty key or more
 * than one space. It gives one line `key=value` for each pair, in order.
 */
export function metadataPairs(header: string): string[] {
  if (header === "") return [];
  return header.split(",").flatMap((pair) => {
    const parts = pair.trim().split(" ");
    const [key, value] = parts;
    if (parts.length > 2 || key === undefined || key === "") return [];
    return [`${key}=${value === undefined ? "" : Buffer.from(value, "base64").toString("utf8")}`];
  });
}

/** The bytes of each upload. */
const BODY = Buffer.from("wirelab upload body");

/** The release of `tus-js-client`: the release of the rig (4.3.1), or the next major release (5.0.0-pre3). */
export type TusRelease = "base" | "next";

/**
 * This function starts a small tus server and an upload of `tus-js-client` with the metadata `metadata`. It gives the
 * pairs that the server reads from the header `Upload-Metadata` of the creation request. An `onError` of the upload
 * rejects.
 */
export async function tusLines(release: TusRelease, metadata: Readonly<Record<string, string>>): Promise<string[]> {
  const creations: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const headers = { "Tus-Resumable": "1.0.0", "Access-Control-Expose-Headers": "Location, Upload-Offset" };
      if (request.method === "POST") {
        const header = request.headers["upload-metadata"];
        creations.push(Array.isArray(header) ? header.join(",") : (header ?? ""));
        response.writeHead(201, { ...headers, Location: `/files/${String(creations.length)}` }).end();
      } else if (request.method === "PATCH") {
        response.writeHead(204, { ...headers, "Upload-Offset": String(Buffer.concat(chunks).length) }).end();
      } else {
        response.writeHead(405, headers).end();
      }
    });
  });
  const { host, port } = peerListen();
  await new Promise<void>((resolve) => server.listen(port, host, () => resolve()));
  try {
    const endpoint = `http://${peerAddressOf(server).authority}/files/`;
    await new Promise<void>((resolve, reject) => {
      const options = {
        endpoint,
        metadata: { ...metadata },
        retryDelays: [],
        storeFingerprintForResuming: false,
        onSuccess: () => resolve(),
        onError: (error: Error) => reject(error),
      };
      const upload = release === "base" ? new tus.Upload(BODY, options) : new tusNext.Upload(BODY, options as unknown as tusNext.UploadOptions);
      upload.start();
    });
    const [first] = creations;
    return first === undefined ? [NO_REQUEST] : metadataPairs(first);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** This function makes one case of a target of `tus-js-client`. A bad case names its bad value. */
function tusCase(release: TusRelease, metadata: Readonly<Record<string, string>>, bad?: " " | ","): ValueCase {
  const keys = Object.keys(metadata);
  const what = `the app gives the keys ${keys.slice(0, -1).join(", ")} and ${keys.at(-1) ?? ""}`;
  const field = "metadata key";
  return {
    dims: bad === undefined ? { field } : { field, badValue: bad },
    detail: bad === undefined ? `${field} | ${what}` : `${field} | ${JSON.stringify(bad)} | ${what}`,
    ...(bad === undefined ? { control: true } : {}),
    expected: Object.entries(metadata).map(([key, value]) => `${key}=${value}`),
    run: () => outcomeOf(() => tusLines(release, metadata), LIMIT_MS),
  };
}

/** This function gives the cases of a target of `tus-js-client` on the release `release`. */
const tusCases = (release: TusRelease): ValueCase[] => [
  tusCase(release, { filename: "report.txt", project: "wirelab" }),
  tusCase(release, { filename: "report.txt", "project name": "wirelab" }, " "),
  tusCase(release, { filename: "report.txt", "owner,team": "ops" }, ","),
];

/**
 * The target `tus-js-client/metadata`. `encodeMetadata` of `tus-js-client` 4.3.1 writes each key as it is. A key with a
 * space makes a pair that the server drops. A key with a comma makes two pairs (F0189).
 */
export const tusMetadataTarget: ValueTarget = { id: "tus-js-client/metadata", package: "tus-js-client", version: "4.3.1", cases: tusCases("base") };

/** The target `tus-js-client-next/metadata`: the same cases on 5.0.0-pre3, which has the same `encodeMetadata` (F0189). */
export const tusNextMetadataTarget: ValueTarget = { id: "tus-js-client-next/metadata", package: "tus-js-client", version: "5.0.0-pre3", cases: tusCases("next") };

/** Each target of C027. */
export const rawFieldTargets: readonly ValueTarget[] = [partysocketRoomTarget, tusMetadataTarget, tusNextMetadataTarget];
