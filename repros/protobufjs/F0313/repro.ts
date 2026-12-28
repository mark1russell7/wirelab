// npm install, then: node repro.ts (Node.js 22.18 or later runs TypeScript directly)
//
// The README tells that verify "checks whether a plain object can be encoded as-is". For a 32-bit field, verify gives no
// problem for a number outside the range of the type. Then encode writes a different number, with no error.
import protobuf from "protobufjs";

const { root } = protobuf.parse(`
  syntax = "proto3";
  message M { int32 int32 = 1; uint32 uint32 = 2; sint32 sint32 = 3; fixed32 fixed32 = 4; sfixed32 sfixed32 = 5; }
`);
const M = root.lookupType("M");

const cases: readonly (readonly [field: string, value: number])[] = [
  ["int32", 2 ** 31 - 1],
  ["int32", 2 ** 31],
  ["uint32", 2 ** 32 - 1],
  ["uint32", 2 ** 32 + 1],
  ["uint32", -1],
  ["sint32", 2 ** 31],
  ["fixed32", 2 ** 32],
  ["sfixed32", 2 ** 31],
];
let wrong = 0;
for (const [field, value] of cases) {
  const problem = M.verify({ [field]: value });
  const back = problem === null ? M.toObject(M.decode(M.encode(M.create({ [field]: value })).finish()), { defaults: true })[field] as number : undefined;
  if (problem === null && back !== value) wrong += 1;
  console.log(`${field.padEnd(8)} ${String(value).padStart(11)}  verify: ${String(problem)}${back === undefined ? "" : `, decoded: ${String(back)}`}`);
}
if (wrong > 0) {
  console.log(`BUG PRESENT: verify accepted ${String(wrong)} values that encode changes.`);
  process.exit(1);
}
console.log("OK: verify refuses each value that its field cannot hold.");
