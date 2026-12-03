/**
 * The range target of `msgpackr` for C025: values at the edge of a fixed-width field of MessagePack. The float32 cases
 * read a float32 (`0xca`) with the options `DECIMAL_ROUND` and `DECIMAL_FIT` of `useFloat32`. The other cases pack a
 * value that does not fit its field, and unpack it.
 */
import { FLOAT32_OPTIONS, Packr, Unpackr } from "msgpackr";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";
import { MSGPACKR } from "./msgpackr.ts";

/** This function gives the MessagePack bytes of `value` as a float32 (`0xca`). Another encoder can send these bytes. */
export function float32Bytes(value: number): Uint8Array {
  const bytes = new Uint8Array(5);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, 0xca);
  view.setFloat32(1, value);
  return bytes;
}

/** The options of `useFloat32` that round each float32 to its decimal digits. */
const ROUNDING = ["DECIMAL_ROUND", "DECIMAL_FIT"] as const;

/** The float32 values of the cases: the control, then the values with no decimal digits. Each value has its catalog word. */
const FLOATS: readonly { readonly value: number; readonly badValue?: string }[] = [
  { value: 1.5 },
  { value: Number.POSITIVE_INFINITY, badValue: "Infinity" },
  { value: Number.NEGATIVE_INFINITY, badValue: "-Infinity" },
  { value: Number.NaN, badValue: "NaN" },
];

/** This function gives the float32 cases: each value with each option of `ROUNDING`. The value 1.5 is the control. */
function float32Cases(): ValueCase[] {
  return ROUNDING.flatMap((mode) =>
    FLOATS.map((one): ValueCase => {
      const name = String(one.value);
      return {
        dims: one.badValue === undefined ? { field: "float32" } : { field: "float32", badValue: one.badValue },
        detail: `float32 | ${name} | unpack with useFloat32 ${mode}`,
        ...(one.badValue === undefined ? { control: true } : {}),
        expected: [name],
        run: () => outcomeOf(() => Promise.resolve([String(new Unpackr({ useFloat32: FLOAT32_OPTIONS[mode] }).unpack(float32Bytes(one.value)))]), 5_000),
      };
    }),
  );
}

/** This function gives the text of an unpacked value: a bigint with its digits, a date with its time, other values as text. */
const valueText = (value: unknown): string => (value instanceof Date ? `date ${String(value.getTime())}` : String(value));

/** This function packs `value` with `packr`, unpacks it with `unpackr` and gives the text of the result. */
const roundTrip = (value: unknown, packr: Packr, unpackr: Unpackr): Promise<readonly string[]> => Promise.resolve([valueText(unpackr.unpack(packr.pack(value)))]);

/** The cases that pack a value at the edge of its field. The pack refuses the value, or the unpack gives it back exactly. */
function packCases(): ValueCase[] {
  const bigints = new Unpackr({ int64AsType: "bigint" });
  return [
    {
      dims: { field: "int64" },
      detail: "int64 | 5n | pack, then unpack as bigint",
      control: true,
      expected: ["5"],
      run: () => outcomeOf(() => roundTrip(5n, new Packr(), bigints), 5_000),
    },
    {
      dims: { field: "int64", badValue: "2^63" },
      detail: "int64 | 2^63 | pack, then unpack as bigint",
      expected: [String(2n ** 63n)],
      run: () => outcomeOf(() => roundTrip(2n ** 63n, new Packr(), bigints), 5_000),
    },
    {
      dims: { field: "int64", badValue: "2^64+5" },
      detail: "int64 | 2^64+5 | pack, then unpack as bigint",
      expected: [String(2n ** 64n + 5n)],
      run: () => outcomeOf(() => roundTrip(2n ** 64n + 5n, new Packr(), bigints), 5_000),
    },
    {
      dims: { field: "datetime", badValue: "NaN date" },
      detail: "datetime | NaN date | pack, then unpack",
      expected: ["date NaN"],
      run: () => outcomeOf(() => roundTrip(new Date(Number.NaN), new Packr(), new Unpackr()), 5_000),
    },
  ];
}

/** The range target of `msgpackr`. */
export const msgpackrRangeTarget: ValueTarget = {
  id: "msgpackr/fixed-width",
  ...MSGPACKR,
  cases: [...float32Cases(), ...packCases()],
};
