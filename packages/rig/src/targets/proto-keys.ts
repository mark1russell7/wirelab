/**
 * The key targets of C002: a decode that writes each key from the peer into a plain object. Each case gives a state
 * from the wire in memory. The reference is a result with the prototype `Object.prototype` and each key as an own key.
 */
import { createRequire } from "node:module";
import { outcomeOf } from "../outcome.ts";
import { REALTIME_JS } from "./realtime-js.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each call in memory, in milliseconds. */
const LIMIT_MS = 5_000;

/** The presence adapter of `@supabase/realtime-js`. `transformState` makes the result of `presenceState()` of a channel. */
interface PresenceAdapter {
  transformState(state: unknown): object;
}

/**
 * The module `dist/main/phoenix/presenceAdapter.js` of `@supabase/realtime-js`. The package has no field `exports`, so
 * the path is public. Each channel gives its presence state through this function.
 */
const presenceAdapter = (createRequire(import.meta.url)("@supabase/realtime-js/dist/main/phoenix/presenceAdapter.js") as { readonly default: PresenceAdapter }).default;

/** This function gives the values of a result: the name of its prototype and its own keys in order. */
export function shapeValues(result: object): readonly string[] {
  const prototype: unknown = Object.getPrototypeOf(result);
  const name = prototype === Object.prototype ? "Object.prototype" : prototype === null ? "null" : Array.isArray(prototype) ? "an array" : "another object";
  return [`prototype ${name}`, `own keys ${Object.getOwnPropertyNames(result).join(", ")}`];
}

/** This function gives the presence state of the wire text `wire`, after `JSON.parse`, as the client gives it. */
const presenceShape = (wire: string): readonly string[] => shapeValues(presenceAdapter.transformState(JSON.parse(wire)));

/** This function gives the wire text of a presence state with the keys `keys`. Each key has one presence. */
const stateOf = (keys: readonly string[]): string =>
  `{${keys.map((key, index) => `${JSON.stringify(key)}:{"metas":[{"phx_ref":"${String(index + 1)}","name":"rig"}]}`).join(",")}}`;

/** This function gives the case of a state with `keys`. The reference keeps each key as an own key. */
function presenceCase(dims: Readonly<Record<string, string>>, detail: string, keys: readonly string[], control = false): ValueCase {
  return {
    dims: { ...dims, container: "state map", value: "array" },
    detail,
    ...(control ? { control: true } : {}),
    expected: [`prototype Object.prototype`, `own keys ${keys.join(", ")}`],
    run: () => outcomeOf(() => Promise.resolve(presenceShape(stateOf(keys))), LIMIT_MS),
  };
}

/**
 * The target `@supabase/realtime-js/presence-state`. Each key of a presence state from the server is the key of a
 * client, and the server takes it from the app. A plain key and the key `constructor` are the controls.
 */
export const realtimePresenceTarget: ValueTarget = {
  id: "@supabase/realtime-js/presence-state",
  package: REALTIME_JS.package,
  version: REALTIME_JS.version,
  cases: [
    presenceCase({}, "plain key", ["user-1"], true),
    presenceCase({}, "the key constructor", ["constructor"], true),
    presenceCase({ key: "__proto__" }, "__proto__ | only key", ["__proto__"]),
    presenceCase({ key: "__proto__" }, "__proto__ | after a plain key", ["user-1", "__proto__"]),
  ],
};

/** The targets of C002, in the order of the report. */
export const protoKeyTargets: readonly ValueTarget[] = [realtimePresenceTarget];
