/**
 * The known fails of the sweeps. This module has the finding of each case that fails on the versions of the rig. A test fails for a line
 * that fails and is not here, and for a line that is here and passes.
 */
import type { ValueTarget } from "../targets/target.ts";
import { valueLines } from "./values.ts";

/**
 * The rows of `docs/ROADMAP.md` of the instances that wait, each with the class that it waits for. The gate of the
 * catalog takes a new finding only with a proven probe of its primary class. A class of this table has no arm with a fix
 * for the instance. A test fails when the class is proven and a line still waits. Then each line gets its finding.
 *
 * W26-R131: a second call of `viem` while the socket connects opens a second socket, and `close()` ends only one of the
 * two. The second socket also keeps its timer, so a line of C004 waits too.
 */
export const SWEEP_WAITS: Readonly<Record<string, string>> = {
  "W26-R131": "C005",
  "W26-R132": "C006",
  "W26-R133": "C010",
  "W26-R134": "C011",
  "W26-R135": "C025",
  "W26-R136": "C028",
  "W26-R137": "C039",
  "W26-R138": "C040",
  "W26-R139": "C045",
  "W26-R140": "C056",
};

/** The details of the cases that fail, by the finding or the row that waits. */
type Fails = Readonly<Record<string, readonly string[]>>;

/** This function gives the finding of each line of a class. The key of `byTarget` is the id of a target. */
function known(byTarget: Readonly<Record<string, Fails>>): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(byTarget).flatMap(([target, fails]) => Object.entries(fails).flatMap(([finding, details]) => details.map((detail) => [`${target} | ${detail}`, finding]))),
  );
}

/** This function gives the detail of each cut of a message at one of `sizes`. */
const cuts = (before: string, after: string, sizes: readonly number[]): string[] => sizes.map((size) => `${before}${String(size)}${after}`);

/** The finding of each case of a sweep that fails on the versions of the rig, by the id of the class. */
export const SWEEP_KNOWN: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  C003: known({
    "@microsoft/signalr/refused-cause": { F0283: ["a refused connection"] },
    "@protobuf-ts/grpcweb-transport/refused-cause": { F0284: ["a refused connection"] },
    "graphql-http/refused-cause": { F0285: ["a refused connection"] },
    "pusher-js/function-cause": { F0297: ["the authorizer of a private channel throws an Error"] },
    "sockjs-client/function-cause": { F0298: ["the function sessionId throws an Error"] },
  }),
  C004: known({
    "@aws-amplify/api-graphql/closed-timers": { F0299: ["the app ends the last subscription"] },
    "@supabase/phoenix/session-timers": { F0287: ["connecting | the app closes the client"] },
    "@supabase/realtime-js/session-timers": { F0015: ["connecting | the app closes the client", "open | the app closes the client"] },
    "phoenix/session-timers": { F0286: ["connecting | the app closes the client"] },
    "viem/session-timers": { "W26-R131": ["connecting | the app closes the client"] },
  }),
  C005: known({
    "viem/session-close": { "W26-R131": ["connecting | the app closes the client"] },
  }),
  C006: known({
    "@aws-amplify/api-graphql/removed-subscriptions": { "W26-R132": ["20 subscriptions start and end"] },
    "apache-arrow/broken-reads": { "W26-R132": ["the app leaves the loop at the first batch"] },
  }),
  C007: known({
    "apache-arrow/ended-source": { F0311: ["the app destroys the stream with no error"] },
  }),
  C009: known({
    "partysocket/function-throws": { F0040: ["the function url throws undefined", "the function url throws null"] },
  }),
  C010: known({
    "@supabase/phoenix/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "@supabase/realtime-js/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "engine.io-client/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "faye-websocket/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "graphql-ws/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "mqtt/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "phoenix/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "pusher-js/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "sockjs-client/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "viem/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "websocket/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
    "ws/throwing-listener": { "W26-R133": ["the first of two listeners throws at the first message"] },
  }),
  C011: known({
    "@supabase/phoenix/old-connection": { "W26-R134": ["the old connection ends late"] },
    "graphql-ws/reopened": { "W26-R134": ["the old connection gives a message and ends late", "the old connection gives a message and ends late, and the app sets no retry"] },
    "rxjs/old-connection": { F0001: ["the old connection ends late"] },
    "tus-js-client/old-request": { "W26-R134": ["the app aborts the upload and starts it again at once"] },
  }),
  C014: known({
    "faye-websocket/native-events": { F0301: ["the app calls close() while the socket connects", "the app calls close() on an open socket", "the peer closes with the code 4000 and a reason", "the peer closes with no code", "the peer cuts the connection"] },
    "websocket/native-events": { F0302: ["the app calls close() while the socket connects", "the app calls close() on an open socket", "the peer closes with the code 4000 and a reason", "the peer closes with no code", "the peer cuts the connection"] },
    "ws/native-events": { F0300: ["the peer cuts the connection"] },
  }),
  C016: known({
    "ws/message-after-close": { F0292: ["a message that comes after the stop"] },
  }),
  C017: known({
    "@protobuf-ts/grpcweb-transport/cut-message": { F0289: cuts("after the end marker frame | ", " of 21 bytes", [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19, 20]) },
    "@supabase/phoenix/cut-message": { F0291: cuts("first frame | ", " of 10 bytes", [3, 4, 5, 6, 7, 8, 9]) },
    "dns-packet/cut-messages": { F0288: ["each cut of a message with one text"] },
    "phoenix/cut-message": { F0290: cuts("first frame | ", " of 10 bytes", [3, 4, 5, 6, 7, 8, 9]) },
  }),
  C020: known({
    "viem/abi-regions": { F0155: ["the data ends before the head of the last parameter"] },
  }),
  C025: known({
    "@msgpack/msgpack/field-range": { F0138: ["a Date with no time"] },
    "protobufjs/field-range": { "W26-R135": ["2^31 in an int32", "2^32+1 in a uint32"] },
  }),
  C028: known({
    "engine.io-client/structured-values-websocket": { "W26-R136": ['the object {"a":{"b":[1,"x"]}}', 'the array ["a",["b",{"c":1}]]'] },
  }),
  C033: known({
    "@supabase/postgrest-js/failed-replies": { F0169: ["a reply 500 with the body null", "a reply 500 with the body false", "a reply 500 with the body 0", 'a reply 500 with the body ""'] },
    "@supabase/realtime-js/empty-failures": { F0304: ["the reply error with the response null"] },
    "apache-arrow/empty-failures": { F0303: ["a 404 with no body", "a 500 with the body null"] },
  }),
  C037: known({
    "@aws-sdk/client-s3/escapes": { F0142: ["a&#x1F600;", "a&#128512;"], F0143: ["&#10;"] },
    "@bufbuild/protobuf/escapes": { F0305: ["\\xFFz", "it\\'s", "a \\\"b\\\""] },
    "mqtt/escapes": { F0306: ["a%40b%3Ac"] },
    "protobufjs/escapes": { F0125: ["\\u00e9", "\\U0001F600"], F0126: ["\\xc3\\xa9", "\\303\\251"] },
  }),
  C039: known({
    "@protobuf-ts/grpcweb-transport/spec-forms": { "W26-R137": ["Application/Grpc-Web+Proto"] },
  }),
  C040: known({
    "@aws-amplify/api-graphql/accept-field": { "W26-R138": ["the field of the client"] },
  }),
  C041: known({
    "graphql-http/header-names": { F0281: ["Content-Type gives the fields of content-type"] },
  }),
  C042: known({
    "socket.io-client/call-options": { F0065: ["a time-out, with the queue of the retries: a call with it between two calls without it"] },
  }),
  C043: known({
    "dns-packet/falsy-values": { F0307: ["the option udpPayloadSize is 0"] },
    "engine.io-client/falsy-messages": { F0278: ["the message ''"] },
    "websocket/falsy-messages": { F0279: ["the message ''"] },
  }),
  C045: known({
    "ethers/retry-wait": { "W26-R139": ["Retry-After: 1", "Retry-After: the date in 3 s", "the app ends the call in the wait"] },
    "graphql-ws/stop-in-backoff": { "W26-R139": ["the app stops the client in the wait before the retry"] },
  }),
  C046: known({
    "@aws-amplify/api-graphql/stalled-handshake": { F0296: ["the app stops the client while the peer does not answer the handshake"] },
    "@microsoft/signalr/stalled-handshake": { F0293: ["the app stops the client while the peer does not answer the handshake"] },
    "@urql/core/stalled-calls": { F0282: ["abort signal | stall before headers", "abort signal | stall mid-body"] },
    "graphql-ws/stalled-handshake": { F0294: ["the app stops the client while the peer does not answer the handshake"] },
    "tus-js-client/stalled-calls": { F0280: ["cut mid-body"] },
    "websocket/stalled-handshake": { F0295: ["the app stops the client while the peer does not answer the handshake"] },
  }),
  C047: known({
    "apache-arrow/paths": { F0310: ["a stream of Node.js with objects"] },
  }),
};

/** This function gives the line of each known fail of `targets` for the class `classId`, in the order of the cases. */
export function sweepKnownLines(classId: string, targets: readonly ValueTarget[]): string[] {
  const lines = SWEEP_KNOWN[classId] ?? {};
  return valueLines(targets).filter((line) => lines[line] !== undefined);
}

/**
 * This function gives one text for each known fail of `knownFails` with a wrong finding. `ofClass` has the findings of the
 * class. `proven` has the classes with a proven probe, and an instance waits only while its class is not one of them.
 */
export function knownFailProblems(knownFails: Readonly<Record<string, string>>, ofClass: ReadonlySet<string>, proven: ReadonlySet<string>): string[] {
  return Object.entries(knownFails).flatMap(([line, finding]) => {
    const waitsFor = SWEEP_WAITS[finding];
    if (waitsFor === undefined) return ofClass.has(finding) ? [] : [`${line}: ${finding} is not a finding of the class.`];
    return proven.has(waitsFor) ? [`${line}: the class ${waitsFor} is proven, so the instance of ${finding} needs its finding.`] : [];
  });
}
