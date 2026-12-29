/**
 * The runner of the decode probes (C020 and C021). For each cell of the matrix of the class, the target makes a valid
 * input and its crafted inputs. A worker decodes each input, and the oracle of the class judges each outcome.
 */
import { matrixRows, random } from "@mark1russell7/rigor-generators";
import { catalog } from "@wirelab/catalog";
import { limitCell } from "./cell-limit.ts";
import { decodeText, runDecode, type DecodeLimits, type DecodeOutcome, type DecodeVia } from "./decode-run.ts";
import { dimensionsOf } from "./matrix.ts";
import type { Verdict } from "./outcome.ts";
import type { DecodeTarget } from "./targets/target.ts";

/** One result of a decode probe: one crafted input of one cell on one target. */
export interface DecodeResult {
  readonly target: string;
  readonly package: string;
  readonly version: string;
  /** The cell of the matrix, as the values of its dimensions joined by ` | `. */
  readonly cell: string;
  readonly variant: string;
  readonly verdict: Verdict;
  readonly outcome: string;
  /** The outcome of the valid input of the cell. A control that gives no value makes each verdict of the cell inconclusive. */
  readonly control: string;
}

/** The run of a decode probe: its results, and each cell of a target that has no crafted input. */
export interface DecodeRun {
  readonly results: readonly DecodeResult[];
  /** Each cell with no crafted input, as `target | cell`. The format of the target has no such field. */
  readonly emptyCells: readonly string[];
}

/** This function gives the cells of the matrix of the class `classId`, in the order of `names`. */
export function cellsOf(classId: string, names: readonly string[]): Record<string, string>[] {
  return matrixRows(dimensionsOf(catalog.classDimensions, classId, names), random(classId)).map((row) =>
    Object.fromEntries(names.map((name) => [name, String(row[name])])),
  );
}

/** This function gives the text of a cell: the values of its dimensions in the order of `names`. */
export const cellText = (cell: Readonly<Record<string, string>>, names: readonly string[]): string => names.map((name) => cell[name] ?? "").join(" | ");

/**
 * This function starts the decode probe of the class `classId` on each target, one input at a time. With `via` set to
 * `wire`, the decoder reads each input from a scripted peer on the route of the rung.
 */
export async function runDecodeProbe(
  classId: string,
  names: readonly string[],
  targets: readonly DecodeTarget[],
  oracle: (outcome: DecodeOutcome) => Verdict,
  limits: DecodeLimits,
  via: DecodeVia = "memory",
): Promise<DecodeRun> {
  const results: DecodeResult[] = [];
  const emptyCells: string[] = [];
  const cells = cellsOf(classId, names);
  for (const target of targets) {
    const decoder = { module: target.module, name: target.decoder };
    for (const cell of cells) {
      const text = cellText(cell, names);
      const crafted = target.crafted(cell);
      if (crafted.length === 0) {
        emptyCells.push(`${target.id} | ${text}`);
        continue;
      }
      const control = await limitCell({ class: classId, line: `${target.id} | ${text} | the valid input` }, () => runDecode(decoder, target.valid(cell), limits, via));
      for (const input of crafted) {
        const outcome = await limitCell({ class: classId, line: `${target.id} | ${text} | ${input.variant}` }, () => runDecode(decoder, input.bytes, limits, via));
        results.push({
          target: target.id,
          package: target.package,
          version: target.version,
          cell: text,
          variant: input.variant,
          verdict: control.kind === "value" ? oracle(outcome) : "inconclusive",
          outcome: decodeText(outcome),
          control: decodeText(control),
        });
      }
    }
  }
  return { results, emptyCells };
}

/** This function gives one line for a result: the target, the cell and the variant. */
const decodeLine = (one: DecodeResult): string => `${one.target} | ${one.cell} | ${one.variant}`;

/** This function gives each fail as one line: the target, the cell and the variant. */
export const decodeFailLines = (run: DecodeRun): string[] => run.results.filter((one) => one.verdict === "fail").map(decodeLine);

/** This function gives each result of `run` whose control gives no value. Such a result is a fault of the rig, not of the target. */
export const decodeRigProblems = (run: DecodeRun): string[] =>
  run.results.filter((one) => !one.control.startsWith("value")).map((one) => `${decodeLine(one)}: the control gives ${one.control}`);
