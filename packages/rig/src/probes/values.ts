/**
 * The value probes: the probes of the classes whose oracle compares the outcome of one call with the values of a
 * correct call. A target gives the cases of one class. The probe module of the class gives the judge. Each class has a
 * file with its judge: `c025.ts` and `c053.ts`.
 */
import { outcomeText, type Outcome, type Verdict } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "../targets/target.ts";
import { caseProblems, replyLine, type ReplyResult } from "./replies.ts";

/** One result of a value probe. It has the fields of a result of a reply probe. */
export type ValueResult = ReplyResult;

/** A judge of a value probe: it gives the verdict of the outcome of a case, from the values of a correct call. */
export type ValueJudge = (outcome: Outcome, expected: readonly string[]) => Verdict;

/** This function tells if the outcome `outcome` is a value with exactly the values `expected`. */
export function sameValues(outcome: Outcome, expected: readonly string[]): boolean {
  return outcome.kind === "value" && JSON.stringify(outcome.values) === JSON.stringify(expected);
}

/** This function gives each problem of the cases of `targets` for the class `classId`: a value outside the catalog. */
export function valueCaseProblems(classId: string, targets: readonly ValueTarget[]): string[] {
  const cases = targets.flatMap((target) => target.cases.map((one) => ({ class: classId, target: target.id, dims: one.dims })));
  return caseProblems(
    cases,
    targets.map((target) => target.id),
  );
}

/** This function gives one line for each case of `targets`: the target and the detail. */
export function valueLines(targets: readonly ValueTarget[], keep: (one: ValueCase) => boolean = () => true): string[] {
  return targets.flatMap((target) => target.cases.filter(keep).map((one) => replyLine({ target: target.id, detail: one.detail })));
}

/** This function makes each call of each case of `targets`, one case at a time, and gives each result. */
export async function runValueCases(classId: string, targets: readonly ValueTarget[], judge: ValueJudge): Promise<ValueResult[]> {
  const results: ValueResult[] = [];
  for (const target of targets) {
    for (const one of target.cases) {
      const outcome = await one.run();
      results.push({
        class: classId,
        target: target.id,
        package: target.package,
        version: target.version,
        detail: one.detail,
        control: one.control === true,
        expected: `value ${JSON.stringify(one.expected)}`,
        verdict: judge(outcome, one.expected),
        outcome: outcomeText(outcome),
      });
    }
  }
  return results;
}
