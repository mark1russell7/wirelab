/**
 * The scalar target of `bson` for C026: the text wrappers of Extended JSON. Each case gives one wrapper to `EJSON.parse`.
 * A wrapper with a bad scalar has no exact value, or a value outside its type. The parse refuses it, or it gives the
 * exact value. The number wrappers and `$timestamp` run in the canonical mode and in the relaxed mode of the parse.
 */
import { EJSON } from "bson";
import { outcomeOf } from "../outcome.ts";
import { BSON } from "./bson.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The two modes of `EJSON.parse`. The canonical mode keeps the BSON types, and the relaxed mode gives JavaScript numbers. */
const MODES = [
  { name: "canonical", relaxed: false },
  { name: "relaxed", relaxed: true },
] as const;

/** One wrapper value of a case: the JSON of the field `v`, and its catalog word when the value is bad. */
interface Input {
  readonly json: string;
  readonly badValue?: string;
  /** The text of the exact value. An empty list tells that the value has no exact value, so only an error is a pass. */
  readonly expected: readonly string[];
}

/**
 * This function gives the text of a value that `EJSON.parse` gives. A number has its digits, and a timestamp has `t`
 * and `i`. A binary has its subtype and its base64.
 */
function valueText(value: unknown): string {
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (value === null || typeof value !== "object") return `${typeof value} ${String(value)}`;
  const name = value.constructor.name;
  if (name === "Timestamp") {
    const stamp = value as { readonly t: number; readonly i: number };
    return `t ${String(stamp.t)} i ${String(stamp.i)}`;
  }
  if (name === "Binary") {
    const binary = value as { readonly sub_type: number; toString(encoding: "base64"): string };
    return `subType ${String(binary.sub_type)} base64 ${binary.toString("base64")}`;
  }
  return String(value);
}

/** This function parses the document `{"v": <json>}` in the mode `relaxed`, and gives the text of the field `v`. */
const parsed = (json: string, relaxed: boolean): Promise<readonly string[]> =>
  Promise.resolve([valueText((EJSON.parse(`{"v":${json}}`, { relaxed }) as { readonly v: unknown }).v)]);

/** This function gives the cases of `wrapper` for each input of `inputs` and each mode of `modes`. The input with no `badValue` is the control. */
function wrapperCases(wrapper: string, inputs: readonly Input[], modes: readonly (typeof MODES)[number][]): ValueCase[] {
  return modes.flatMap((mode) =>
    inputs.map((one): ValueCase => {
      const value = one.badValue ?? "valid";
      return {
        dims: one.badValue === undefined ? { wrapper } : { wrapper, badValue: one.badValue },
        detail: `${wrapper} | ${value} | EJSON.parse ${mode.name}`,
        ...(one.badValue === undefined ? { control: true } : {}),
        expected: one.expected,
        run: () => outcomeOf(() => parsed(one.json, mode.relaxed), 5_000),
      };
    }),
  );
}

/** The cases of the number wrappers and of `$timestamp`. A value outside its type has no exact value in that type. */
function numberCases(): ValueCase[] {
  return [
    ...wrapperCases(
      "$numberInt",
      [
        { json: '{"$numberInt":"42"}', expected: ["42"] },
        { json: '{"$numberInt":"2147483648"}', badValue: "2147483648", expected: ["2147483648"] },
        { json: '{"$numberInt":"12abc"}', badValue: "12abc", expected: [] },
      ],
      MODES,
    ),
    ...wrapperCases(
      "$numberLong",
      [
        { json: '{"$numberLong":"5"}', expected: ["5"] },
        { json: '{"$numberLong":"9223372036854775808"}', badValue: "2^63", expected: [] },
      ],
      MODES,
    ),
    ...wrapperCases(
      "$timestamp",
      [
        { json: '{"$timestamp":{"t":1,"i":2}}', expected: ["t 1 i 2"] },
        { json: '{"$timestamp":{"t":4294967296,"i":1}}', badValue: "2^32", expected: [] },
      ],
      MODES,
    ),
  ];
}

/** The cases of `$binary`. The two modes parse a binary in the same way, so these cases use only the canonical mode. */
function binaryCases(): ValueCase[] {
  const canonical = MODES.filter((mode) => mode.name === "canonical");
  return [
    ...wrapperCases(
      "$binary subType",
      [
        { json: '{"$binary":{"base64":"AQID","subType":"05"}}', expected: ["subType 5 base64 AQID"] },
        { json: '{"$binary":{"base64":"AQID","subType":"100"}}', badValue: "100", expected: [] },
        { json: '{"$binary":{"base64":"AQID","subType":"zz"}}', badValue: "zz", expected: [] },
      ],
      canonical,
    ),
    ...wrapperCases(
      "$binary base64",
      [
        { json: '{"$binary":{"base64":"AQID","subType":"00"}}', expected: ["subType 0 base64 AQID"] },
        { json: '{"$binary":{"base64":"!!!!","subType":"00"}}', badValue: "!!!!", expected: [] },
      ],
      canonical,
    ),
  ];
}

/** The scalar target of `bson`. */
export const bsonEjsonTarget: ValueTarget = {
  id: "bson/ejson",
  ...BSON,
  cases: [...numberCases(), ...binaryCases()],
};
