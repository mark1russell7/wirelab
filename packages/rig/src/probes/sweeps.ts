/**
 * The runs of the sweep targets: `socket-sweeps.ts`, `http-sweeps.ts` and `falsy-codecs.ts`. A sweep gives one case of
 * a class to each client of a table. Most clients pass, and a pass closes the pair of the package and the class in
 * `docs/class-sweep.json`. This module has the finding of each case that fails.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The count of the targets that a sweep runs at the same time. */
const LANES = 4;

/**
 * This function starts the probe of the class `classId` on `targets` and gives each result, in the order of the targets.
 * `lanes` is the count of the targets that run at the same time. A sweep that reads a count of the process has one lane.
 */
export async function runSweep(classId: string, targets: readonly ValueTarget[], lanes: number = LANES): Promise<ValueResult[]> {
  const results: ValueResult[][] = [];
  let next = 0;
  const lane = async (): Promise<void> => {
    for (let index = next++; index < targets.length; index = next++) {
      const target = targets[index];
      if (target !== undefined) results[index] = await runValueCases(classId, [target], exactValue);
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));
  return results.flat();
}

/**
 * The row of `docs/ROADMAP.md` of a new instance of C005. The gate of the catalog takes a new finding only with a proven
 * probe of its primary class. The probe of C005 has no arm. A second call of `viem` while the socket connects
 * opens a second socket, and `close()` ends only one of the two. The second socket also keeps its timer, so a line of
 * C004 waits too. A test fails when the class `WAITS_FOR` is proven and a line still waits. Then each line gets its finding.
 */
export const WAITS = "W26-R131";

/** The primary class of the instance that waits. */
export const WAITS_FOR = "C005";

/** The falsy error bodies of `@supabase/postgrest-js`, each with F0169. */
const POSTGREST_BODIES = Object.fromEntries(["null", "false", "0", '""'].map((body) => [`@supabase/postgrest-js/failed-replies | a reply 500 with the body ${body}`, "F0169"]));

/**
 * The finding of each case of a sweep that fails on the versions of the rig, by the id of the class.
 *
 * C003: `@microsoft/signalr`, `@protobuf-ts/grpcweb-transport` and `graphql-http` make a new error from the message of
 * the error of `fetch`, and they drop its cause (F0283, F0284, F0285). C004: `@supabase/realtime-js` has F0015,
 * and `phoenix` and its fork `@supabase/phoenix` keep the timer of a join (F0286, F0287). The fault of `viem` waits (`WAITS`).
 *
 * C041: `graphql-http` sends its `content-type` beside the `Content-Type` of the app (F0281). C043: `engine.io-client`
 * gives `undefined` for an empty text message (F0278), and `websocket` gives no event for it (F0279). C046: `@urql/core`
 * replaces the signal of the app (F0282), and `tus-js-client` waits for the end of a body that the peer cut (F0280).
 */
export const SWEEP_KNOWN: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  C003: {
    "@microsoft/signalr/refused-cause | a refused connection": "F0283",
    "@protobuf-ts/grpcweb-transport/refused-cause | a refused connection": "F0284",
    "graphql-http/refused-cause | a refused connection": "F0285",
  },
  C004: {
    "@supabase/phoenix/session-timers | connecting | the app closes the client": "F0287",
    "@supabase/realtime-js/session-timers | connecting | the app closes the client": "F0015",
    "@supabase/realtime-js/session-timers | open | the app closes the client": "F0015",
    "phoenix/session-timers | connecting | the app closes the client": "F0286",
    "viem/session-timers | connecting | the app closes the client": WAITS,
  },
  C005: { "viem/session-close | connecting | the app closes the client": WAITS },
  C033: POSTGREST_BODIES,
  C041: { "graphql-http/header-names | Content-Type gives the fields of content-type": "F0281" },
  C043: {
    "engine.io-client/falsy-messages | the message ''": "F0278",
    "websocket/falsy-messages | the message ''": "F0279",
  },
  C046: {
    "@urql/core/stalled-calls | abort signal | stall before headers": "F0282",
    "@urql/core/stalled-calls | abort signal | stall mid-body": "F0282",
    "tus-js-client/stalled-calls | cut mid-body": "F0280",
  },
};

/** This function gives the line of each known fail of `targets` for the class `classId`, in the order of the cases. */
export function sweepKnownLines(classId: string, targets: readonly ValueTarget[]): string[] {
  const known = SWEEP_KNOWN[classId] ?? {};
  return valueLines(targets).filter((line) => known[line] !== undefined);
}
