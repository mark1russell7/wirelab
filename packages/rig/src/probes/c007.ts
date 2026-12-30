/**
 * The probe of C007: each call settles in its limit, also when its request drops or its connection ends. The probe
 * starts each case in a new worker, and the scenario waits for the call until the limit.
 */
import type { Verdict } from "../outcome.ts";
import { runScenario, type ScenarioRun } from "../scenario-run.ts";
import type { SettleTarget } from "../targets/target.ts";
import { caseProblems, replyLine } from "./replies.ts";

/** The id of the class. */
export const CLASS_ID = "C007";

/** The time in ms that a worker waits after its scenario, before it gives its report. */
const SETTLE_MS = 100;

/** This function is the oracle of C007: the call resolved or rejected in its limit. */
export function settleVerdict(run: ScenarioRun): Verdict {
  if (run.report.fault !== undefined || run.report.outcome === undefined) return "inconclusive";
  return run.report.outcome.settled ? "pass" : "fail";
}

/** This function gives the text of a result. */
export function settleText(run: ScenarioRun): string {
  if (run.report.fault !== undefined) return run.report.fault;
  if (run.report.outcome === undefined) return "no outcome";
  return `${run.report.outcome.settled ? "settled" : "pending"} (${run.report.outcome.outcome})`;
}

/** The result of one case. */
export interface SettleResult {
  readonly class: string;
  readonly target: string;
  readonly package: string;
  readonly version: string;
  readonly detail: string;
  readonly control: boolean;
  readonly expected: string;
  readonly verdict: Verdict;
  readonly outcome: string;
}

/** This function gives each problem of the cases of `targets`: a value outside the catalog. */
export function settleCaseProblems(targets: readonly SettleTarget[]): string[] {
  const cases = targets.flatMap((target) =>
    target.cases.map((one) => ({ class: CLASS_ID, target: target.id, dims: { call: one.call, cause: one.cause, phase: one.phase } })),
  );
  return caseProblems(
    cases,
    targets.map((target) => target.id),
  );
}

/** The finding of each case that fails on the version of the rig, by the line of the case. */
export const KNOWN_SETTLE_FAILS: Readonly<Record<string, string>> = {
  "realtime-js/push-buffer | the first of 101 pushes before the join, which the buffer drops": "F0018",
  "socket.io-client/volatile | a volatile emitWithAck with no timeout while the client connects": "F0056",
  "mqtt/unset-topic-alias | a QoS 1 publish with an empty topic and a Topic Alias that the client did not set": "F0090",
  "viem/subscribe | an IPC subscribe that the peer cuts": "F0157",
  "viem/subscribe | a WebSocket unsubscribe while the socket is closed": "F0153",
  "birpc/on-request | a call that the peer answers, through a hook that does not wait for next()": "F0187",
  "birpc/on-request | a call that the peer does not answer, through a hook that does not wait for next()": "F0187",
  "grpc-js/unary-messages | a unary call that gets 2 messages and the status OK": "F0250",
  "graphql-ws/app-functions | a subscription whose url function rejects": "F0264",
  "graphql-ws/app-functions | a new subscription after the url function rejected one time": "F0264",
  "connect-node/session | a request in the same task after abort() stopped the connect of the first request": "F0276",
};

/** This function gives one line for a case or a result: the target and the detail. */
export const settleLine = (one: { readonly target: string; readonly detail: string }): string => `${one.target} | ${one.detail}`;

/** This function gives the line of each known fail of `targets`, in the order of the cases. */
export function knownSettleFails(targets: readonly SettleTarget[]): string[] {
  return targets
    .flatMap((target) => target.cases.map((one) => settleLine({ target: target.id, detail: one.detail })))
    .filter((one) => KNOWN_SETTLE_FAILS[one] !== undefined);
}

/** This function gives each result of `results` that is not a verdict of the target: a fault of the rig, or a control that fails. */
export function settleRigProblems(results: readonly SettleResult[]): string[] {
  return results.filter((one) => one.verdict === "inconclusive" || (one.control && one.verdict !== "pass")).map((one) => `${settleLine(one)}: ${one.outcome}`);
}

/** This function gives the line of each fail of `results`. */
export const settleFailLines = (results: readonly SettleResult[]): string[] => results.filter((one) => one.verdict === "fail").map(settleLine);

/** This function starts each case of each target, one case at a time, and gives each result. */
export async function runSettleProbe(targets: readonly SettleTarget[]): Promise<SettleResult[]> {
  const results: SettleResult[] = [];
  for (const target of targets) {
    for (const one of target.cases) {
      const run = await runScenario(target.module, one.scenario, { cell: { class: CLASS_ID, line: replyLine({ target: target.id, detail: one.detail }) }, settleMs: SETTLE_MS });
      results.push({
        class: CLASS_ID,
        target: target.id,
        package: target.package,
        version: target.version,
        detail: one.detail,
        control: one.control === true,
        expected: "the call resolves or rejects in its limit",
        verdict: settleVerdict(run),
        outcome: settleText(run),
      });
    }
  }
  return results;
}
