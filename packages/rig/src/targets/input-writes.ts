/**
 * The targets of C052: functions that take an object of the app. Each case starts the function in memory, and compares
 * the input before and after the call. A function that does not document a change of its input keeps it unchanged.
 */
import { Presence } from "phoenix";
import * as base from "tus-js-client";
import * as next from "tus-js-client-5";
import { errorMessage } from "@mark1russell7/text";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each call in memory, in milliseconds. */
const LIMIT_MS = 5_000;

/** The kinds of input of the class. Each one is a value of the dimension `input` of the catalog. */
export type InputKind = "state object" | "options array of objects";

/** This function gives the text form of `value`, with its keys in the order of the object. */
function textOf(value: unknown): string {
  return JSON.stringify(value);
}

/** This function gives "input unchanged" when the text form of the input is the same before and after, or "input changed". */
export function inputState(before: string, input: unknown): string {
  return textOf(input) === before ? "input unchanged" : "input changed";
}

/** This function gives the case of `call`. The run gives the values of the call, or the outcome of an error or a timeout. */
function inputCase(input: InputKind, detail: string, expected: readonly string[], call: () => Promise<readonly string[]>, control = false): ValueCase {
  return {
    dims: { input },
    detail,
    ...(control ? { control: true } : {}),
    expected,
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/** The bytes of each upload. The first part has 10 bytes. */
const BODY = Buffer.from("wirelab upload body");

/** The largest count of requests of one upload. A loop of the client stops at this count with an error. */
const MAX_REQUESTS = 12;

/**
 * This function gives an in-memory tus peer as an `HttpStack`. A creation request makes an upload. A `PATCH` adds its
 * bytes to the offset. A `HEAD` of a known part reports that the part is complete.
 */
function memoryStack(): base.HttpStack {
  let requests = 0;
  let made = 0;
  return {
    getName: () => "wirelab-memory",
    createRequest(method, url) {
      const headers = new Map<string, string>();
      return {
        getMethod: () => method,
        getURL: () => url,
        setHeader: (name, value) => void headers.set(name, value),
        getHeader: (name) => headers.get(name),
        setProgressHandler: () => undefined,
        abort: () => Promise.resolve(),
        getUnderlyingObject: () => null,
        send(body: unknown) {
          requests += 1;
          if (requests > MAX_REQUESTS) return Promise.reject(new Error(`more than ${String(MAX_REQUESTS)} requests`));
          const reply = new Map<string, string>([["Tus-Resumable", "1.0.0"]]);
          let status = 405;
          if (method === "HEAD") {
            status = 200;
            reply.set("Upload-Offset", "10").set("Upload-Length", "10");
          } else if (method === "POST") {
            made += 1;
            status = 201;
            reply.set("Location", `http://peer.invalid/files/${String(made)}`);
          } else if (method === "PATCH") {
            status = 204;
            reply.set("Upload-Offset", String(Number(headers.get("Upload-Offset") ?? "0") + byteCount(body)));
          }
          return Promise.resolve({ getStatus: () => status, getHeader: (name: string) => reply.get(name), getBody: () => "", getUnderlyingObject: () => null });
        },
      };
    },
  };
}

/** This function gives the count of bytes of a request body: a `Buffer` of release 4 or a `DataView` of release 5. */
function byteCount(body: unknown): number {
  if (ArrayBuffer.isView(body)) return body.byteLength;
  return 0;
}

/** A URL storage that keeps nothing. */
const NO_STORAGE: base.UrlStorage = {
  findAllUploads: () => Promise.resolve([]),
  findUploadsByFingerprint: () => Promise.resolve([]),
  removeUpload: () => Promise.resolve(),
  addUpload: () => Promise.resolve("wirelab-key"),
};

/** The URLs of the two parts of an earlier upload. */
const OLD_PARTS = ["http://peer.invalid/files/old-1", "http://peer.invalid/files/old-2"];

/**
 * This function starts a parallel upload of two parts with the boundaries of the app on the release `release`. When
 * `resume` is true, the upload resumes the parts of an earlier upload. It gives the callback of the end and the state of
 * the boundaries.
 */
async function parallelUpload(release: "base" | "next", resume: boolean): Promise<readonly string[]> {
  const boundaries = [
    { start: 0, end: 10 },
    { start: 10, end: BODY.length },
  ];
  const before = textOf(boundaries);
  const end = await new Promise<string>((resolve) => {
    const options: base.UploadOptions = {
      endpoint: "http://peer.invalid/files/",
      parallelUploads: 2,
      parallelUploadBoundaries: boundaries,
      retryDelays: [],
      httpStack: memoryStack(),
      urlStorage: NO_STORAGE,
      fingerprint: () => Promise.resolve("wirelab-fingerprint"),
      onSuccess: () => resolve("onSuccess"),
      onError: (error) => resolve(`onError ${errorMessage(error).split("\n")[0] ?? ""}`),
    };
    const upload = release === "base" ? new base.Upload(BODY, options) : new next.Upload(BODY, options as unknown as next.UploadOptions);
    if (resume) upload.resumeFromPreviousUpload({ parallelUploadUrls: OLD_PARTS, urlStorageKey: "wirelab-key" } as base.PreviousUpload & next.PreviousUpload);
    upload.start();
  });
  return [end, inputState(before, boundaries)];
}

/** The values of an upload that ends with success and keeps the boundaries of the app. */
const KEPT = ["onSuccess", "input unchanged"] as const;

/** This function gives the cases of the option `parallelUploadBoundaries` on the release `release`. */
function boundaryCases(release: "base" | "next"): ValueCase[] {
  return [
    inputCase("options array of objects", "options array of objects | a new parallel upload", KEPT, () => parallelUpload(release, false), true),
    inputCase("options array of objects", "options array of objects | a resumed parallel upload", KEPT, () => parallelUpload(release, true)),
  ];
}

/**
 * The target `tus-js-client/parallel-boundaries`. A parallel upload reads the boundaries of its parts from the option
 * `parallelUploadBoundaries`. A new upload is the control.
 */
export const tusBoundariesTarget: ValueTarget = {
  id: "tus-js-client/parallel-boundaries",
  package: "tus-js-client",
  version: "4.3.1",
  cases: boundaryCases("base"),
};

/**
 * The target `tus-js-client-next/parallel-boundaries`: the same cases on the next major release, which copies the
 * boundaries. It is not in the targets of the probe, because it has no bad case. Its test shows that the oracle passes the fix.
 */
export const tusNextBoundariesTarget: ValueTarget = {
  id: "tus-js-client-next/parallel-boundaries",
  package: "tus-js-client",
  version: "5.0.0-pre3",
  cases: boundaryCases("next"),
};

/** The type of a presence state of `phoenix`. */
type PresenceState = Parameters<typeof Presence.syncState>[0];

/** This function gives a state with two users, as `syncState` makes it. Its prototype is null. */
function syncedState(): PresenceState {
  return Presence.syncState({}, {
    u1: { metas: [{ id: 1, phx_ref: "1" }, { id: 1, phx_ref: "2" }] },
    u2: { metas: [{ id: 2, phx_ref: "3" }] },
  });
}

/** A diff in which user `u3` joins and one meta of each other user leaves. */
const DIFF = {
  joins: { u3: { metas: [{ id: 3, phx_ref: "4" }] } },
  leaves: { u1: { metas: [{ id: 1, phx_ref: "1" }] }, u2: { metas: [{ id: 2, phx_ref: "3" }] } },
};

/** This function starts `update` with `state`, and gives the state of the input and the identity of the result. */
function presenceValues(state: PresenceState, update: (state: PresenceState) => PresenceState): Promise<readonly string[]> {
  const before = textOf(state);
  const result = update(state);
  return Promise.resolve([inputState(before, state), result === state ? "result the input object" : "result a new object"]);
}

/** The values of an update that keeps its input and gives a new state. */
const NEW_STATE = ["input unchanged", "result a new object"] as const;

/**
 * The target `phoenix/presence`. `Presence.syncState` and `Presence.syncDiff` give the next presence state.
 * `syncState` keeps the state that it is given, so its case is the control.
 */
export const phoenixPresenceTarget: ValueTarget = {
  id: "phoenix/presence",
  package: "phoenix",
  version: "1.8.17",
  cases: [
    inputCase("state object", "state object | syncState", NEW_STATE, () => presenceValues(syncedState(), (state) => Presence.syncState(state, { u3: { metas: [{ id: 3, phx_ref: "4" }] } })), true),
    inputCase("state object", "state object | syncDiff of a state from syncState", NEW_STATE, () => presenceValues(syncedState(), (state) => Presence.syncDiff(state, DIFF))),
    inputCase("state object", "state object | syncDiff of a plain state", NEW_STATE, () => presenceValues({ u1: { metas: [{ id: 1, phx_ref: "1" }, { id: 1, phx_ref: "2" }] } }, (state) => Presence.syncDiff(state, { joins: {}, leaves: { u1: { metas: [{ id: 1, phx_ref: "1" }] } } }))),
  ],
};

/** The targets of C052, in the order of the report. */
export const inputWriteTargets: readonly ValueTarget[] = [tusBoundariesTarget, phoenixPresenceTarget];
