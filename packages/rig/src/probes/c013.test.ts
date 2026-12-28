import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { lifecycleTargets } from "../targets/lifecycle-targets.ts";
import { phaseCallTargets } from "../targets/reconnect-sweeps.ts";
import type { LifecycleDriver, LifecycleObservation, LifecycleTarget } from "../targets/target.ts";
import { earlyCloseTargets } from "../targets/socket-sweeps.ts";
import {
  CLASS_ID,
  KNOWN_LIFECYCLE_FAILS,
  cellProblems,
  knownLifecycleFails,
  lifecycleFailLines,
  lifecycleLine,
  modelAfter,
  modelOf,
  observationText,
  parseSequence,
  runLifecycleProbe,
  runSequenceProbe,
  sameAsModel,
  sequenceProblems,
  settled,
  settleTime,
  traceSequence,
  type LifecycleResult,
  type SequenceTrace,
} from "./c013.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, as in `replies.test.ts`. */
const arm = currentArm(process.env);
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** The arm of this run is an arm of the lifecycle probe: its class is C013, and each of its targets is a lifecycle target. */
const lifecycleArm =
  arm !== undefined && arm.arm.class === "C013" && arm.arm.targets.every((id) => lifecycleTargets.some((one) => one.id === id));

/** The known fails, by the line of the cell: the findings of the cell, and what the rig sees at its end. */
const KNOWN = KNOWN_LIFECYCLE_FAILS;

/** This function gives one line for a cell or a result: the target and the detail. */
const line = lifecycleLine;

/** This function gives each fail of `results` as one line: the target, the detail and the outcome. */
const failLines = lifecycleFailLines;

/** This function gives the fail line of each known fail of the targets with an id in `ids`, in the order of the cells. */
const knownFails = (ids: readonly string[]): string[] => knownLifecycleFails(lifecycleTargets.filter((target) => ids.includes(target.id)));

describe("the cells of C013", () => {
  it("use only values of the catalog, and the model has a rule for each cell", () => {
    expect(cellProblems(lifecycleTargets)).toEqual([]);
  });

  it("and the calls of each sequence use only values of the catalog, and the model has a rule for each call", () => {
    expect(sequenceProblems(lifecycleTargets)).toEqual([]);
    for (const target of lifecycleTargets) expect(target.sequence?.calls.length ?? 1).toBeGreaterThan(0);
  });

  it("give each target one control at least", () => {
    for (const target of lifecycleTargets) expect(target.cells.some((cell) => cell.control === true)).toBe(true);
  });

  it("name a finding of C013 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === "C013").map((one) => one.finding);
    const cells = lifecycleTargets.flatMap((target) => target.cells.map((cell) => ({ line: line({ target: target.id, detail: cell.detail }), cell })));
    for (const [key, known] of Object.entries(KNOWN)) {
      expect(known.findings.length).toBeGreaterThan(0);
      for (const finding of known.findings) expect(ofClass).toContain(finding);
      expect(cells.filter((one) => one.line === key).map((one) => one.cell.control)).toEqual([undefined]);
    }
    for (const [target, finding] of Object.entries(KNOWN_SEQUENCES)) {
      expect(ofClass).toContain(finding);
      expect(lifecycleTargets.map((one) => one.id)).toContain(target);
    }
  });
});

describe("the known fails of C013", () => {
  /** This function gives the results of a run that sees `sees` at the end of each cell with a known fail, and the model at the end of each other cell. */
  function resultsOf(sees: (line: string) => LifecycleObservation | undefined): LifecycleResult[] {
    return lifecycleTargets.flatMap((target) =>
      target.cells.flatMap((cell): LifecycleResult[] => {
        const expected = modelOf(cell);
        if (expected === undefined) return [];
        const observed = sees(line({ target: target.id, detail: cell.detail })) ?? expected;
        const base = { class: CLASS_ID, target: target.id, package: target.package, version: target.version, detail: cell.detail, control: cell.control === true };
        return [{ ...base, expected: observationText(expected), verdict: sameAsModel(observed, expected), outcome: observationText(observed) }];
      }),
    );
  }
  const all = lifecycleTargets.map((one) => one.id);

  it("pin an observation that is not the observation of the model", () => {
    const cells = new Map(lifecycleTargets.flatMap((target) => target.cells.map((cell) => [line({ target: target.id, detail: cell.detail }), cell] as const)));
    for (const [key, known] of Object.entries(KNOWN)) {
      const cell = cells.get(key);
      if (cell === undefined) throw new Error(`No cell has the line "${key}".`);
      const expected = modelOf(cell);
      if (expected === undefined) throw new Error(`The model has no rule for "${key}".`);
      expect([key, sameAsModel(known.sees, expected)]).toEqual([key, "fail"]);
    }
  });

  it("give a fail line with the outcome for each known fail, in the order of the cells", () => {
    const lines = knownFails(all);
    expect(lines.length).toBe(Object.keys(KNOWN).length);
    expect(knownFails(["partysocket/ws"])).toEqual([
      "partysocket/ws | reconnect() of an open socket whose shouldReconnectOnClose refuses the code 1000: state closed, 0 sessions on the peer",
      "partysocket/ws | reconnect() during a backoff wait of 10 s: state closed, 0 sessions on the peer",
    ]);
    expect(lines).toContain(
      "engine.io-client/socket | a reset of the probe WebSocket after its pong, while polling pauses, then a send: state open, 1 session on the peer, the send did not reach the peer",
    );
    expect(failLines(resultsOf((key) => KNOWN[key]?.sees))).toEqual(lines);
  });

  it("refuse a known fail whose outcome changed, also when its verdict stays a fail", () => {
    for (const [key, known] of Object.entries(KNOWN)) {
      // Two sessions more are a different observation. For each known fail, it is not the observation of the model.
      const changed: LifecycleObservation = { ...known.sees, peerSessions: known.sees.peerSessions + 2 };
      const results = resultsOf((one) => (one === key ? changed : KNOWN[one]?.sees));
      expect(results.filter((one) => one.verdict === "fail").length).toBe(Object.keys(KNOWN).length);
      expect(failLines(results)).not.toEqual(knownFails(all));
    }
  });

  it("refuse a known fail whose send reached the peer, when the pin says that it did not", () => {
    const key = "engine.io-client/socket | a reset of the probe WebSocket after its pong, while polling pauses, then a send";
    // This is the observation of a client that a server closes after two polls of one session.
    const closed: LifecycleObservation = { state: "closed", peerSessions: 0, delivered: true };
    const results = resultsOf((one) => (one === key ? closed : KNOWN[one]?.sees));
    expect(results.filter((one) => one.verdict === "fail").length).toBe(Object.keys(KNOWN).length);
    expect(failLines(results)).not.toEqual(knownFails(all));
  });
});

describe("the model of C013", () => {
  it("gives a close or a close packet of the peer the end of each session, and a connect or a reconnect one session", () => {
    expect(modelOf({ call: "close", phase: "handshake" })).toEqual({ state: "closed", peerSessions: 0 });
    expect(modelOf({ call: "connect", phase: "handshake" })).toEqual({ state: "open", peerSessions: 1 });
    expect(modelOf({ call: "reconnect", phase: "backoff" })).toEqual({ state: "open", peerSessions: 1 });
    expect(modelOf({ call: "connect", phase: "closing" })).toEqual({ state: "open", peerSessions: 1 });
    expect(modelOf({ call: "peer close packet", phase: "open" })).toEqual({ state: "closed", peerSessions: 0 });
    expect(modelOf({ call: "peer transport close", phase: "upgrade" })).toEqual({ state: "open", peerSessions: 1, delivered: true });
    expect(modelOf({ call: "abort", phase: "connecting" })).toEqual({ state: "closed", peerSessions: 0 });
    expect(modelOf({ call: "subscribe", phase: "handshake" })).toEqual({ state: "open", peerSessions: 1 });
    expect(modelOf({ call: "send", phase: "open" })).toBe(undefined);
  });

  it("gives a sequence the state of its last call, from an open client with one session", () => {
    expect(modelAfter([])).toEqual({ state: "open", peerSessions: 1 });
    expect(modelAfter(["close"])).toEqual({ state: "closed", peerSessions: 0 });
    expect(modelAfter(["close", "connect"])).toEqual({ state: "open", peerSessions: 1 });
    expect(modelAfter(["connect", "connect", "close"])).toEqual({ state: "closed", peerSessions: 0 });
    expect(modelAfter(["close", "reconnect"])).toEqual({ state: "open", peerSessions: 1 });
    expect(modelAfter(["peer close packet", "close"])).toEqual({ state: "closed", peerSessions: 0 });
    expect(() => modelAfter(["send"])).toThrow('no rule for the call "send"');
    // The rule of a peer transport close has a delivery, so a sequence does not use it.
    expect(() => modelAfter(["peer transport close"])).toThrow("no rule");
  });

  it("compares the state, the sessions on the peer and the delivery of a send", () => {
    expect(sameAsModel({ state: "open", peerSessions: 1 }, { state: "open", peerSessions: 1 })).toBe("pass");
    expect(sameAsModel({ state: "open", peerSessions: 2 }, { state: "open", peerSessions: 1 })).toBe("fail");
    expect(sameAsModel({ state: "closed", peerSessions: 1 }, { state: "open", peerSessions: 1 })).toBe("fail");
    expect(sameAsModel({ state: "open", peerSessions: 1, delivered: false }, { state: "open", peerSessions: 1, delivered: true })).toBe("fail");
    expect(sameAsModel({ state: "open", peerSessions: 1 }, { state: "open", peerSessions: 1, delivered: true })).toBe("fail");
    expect(sameAsModel({ state: "open", peerSessions: 1, delivered: true }, { state: "open", peerSessions: 1 })).toBe("pass");
  });
});

describe.runIf(rigEnabled)("the lifecycle probe of C013 on each lifecycle target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runLifecycleProbe(lifecycleTargets);
    writeReport(results, "c013-lifecycle");
    expect(results.filter((one) => one.verdict === "inconclusive").map(line)).toEqual([]);
    expect(results.filter((one) => one.control && one.verdict !== "pass").map(line)).toEqual([]);
    expect(failLines(results)).toEqual(knownFails(lifecycleTargets.map((one) => one.id)));
  }, 240_000);
});

/**
 * The finding of each target whose random sequences fail on the version of the rig. The shortest failed sequence depends on
 * the timing of the client, so the gate compares the targets, and the report gives each sequence.
 *
 * The first run in CI gave `[close, connect]` on realtime-js: F0016. It gave `[peer close packet]` on engine.io, after the
 * upgrade to WebSocket: F0035.
 */
const KNOWN_SEQUENCES: Readonly<Record<string, string>> = {
  "engine.io-client/socket": "F0035",
  "realtime-js/client": "F0016",
};

describe.runIf(rigEnabled)("the random sequences of C013 on each lifecycle target", () => {
  it("fail only on the targets with a known finding, and each sequence starts", async () => {
    const results = await runSequenceProbe(lifecycleTargets);
    writeReport(results, "c013-sequences");
    expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${one.target}: ${one.outcome}`)).toEqual([]);
    expect(results.filter((one) => one.verdict === "fail").map((one) => one.target)).toEqual(
      lifecycleTargets.map((one) => one.id).filter((id) => KNOWN_SEQUENCES[id] !== undefined),
    );
  }, 600_000);
});

describe.runIf(process.env["RIG"] === "1" && lifecycleArm)("the lifecycle probe of C013 on an arm", () => {
  it("finds the known fails on the base commit, and no fail on the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const targets = lifecycleTargets.filter((one) => arm.arm.targets.includes(one.id));
    const results = await runLifecycleProbe(targets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    expect(results.filter((one) => one.verdict === "inconclusive").map(line)).toEqual([]);
    expect(results.filter((one) => one.control && one.verdict !== "pass").map(line)).toEqual([]);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    expect(failLines(results)).toEqual(arm.kind === "base" ? knownFails(targets.map((one) => one.id)) : []);
  }, 120_000);
});

/** This function gives a driver whose observation follows `script`: each entry starts at its time in milliseconds after the start. */
function scriptedDriver(script: readonly (readonly [number, LifecycleObservation])[]): LifecycleDriver {
  const start = Date.now();
  return {
    call: () => undefined,
    observe: () => script.filter(([atMs]) => atMs <= Date.now() - start).at(-1)?.[1] ?? { state: "closed", peerSessions: 0 },
    dispose: async () => undefined,
  };
}

const CLOSED: LifecycleObservation = { state: "closed", peerSessions: 0 };
const OPEN: LifecycleObservation = { state: "open", peerSessions: 1 };

describe("the settle of C013 (W26-R45)", () => {
  it("does not accept a stale agreement: the client opens after the first read and closes later", async () => {
    // The trace of CI, at a scale of 1 to 4: closed at 0 ms, open at 10 ms, closed at 250 ms.
    const start = Date.now();
    const observed = await settled(scriptedDriver([[0, CLOSED], [10, OPEN], [250, CLOSED]]), CLOSED, 1_000, 50, 5);
    expect(observed).toEqual(CLOSED);
    expect(Date.now() - start).toBeGreaterThanOrEqual(300);
  });

  it("starts the hold again after a break in the agreement", async () => {
    const start = Date.now();
    const observed = await settled(scriptedDriver([[0, CLOSED], [30, OPEN], [60, CLOSED]]), CLOSED, 1_000, 80, 5);
    expect(observed).toEqual(CLOSED);
    expect(Date.now() - start).toBeGreaterThanOrEqual(140);
  });

  it("gives the last observation when no agreement starts in the limit", async () => {
    expect(await settled(scriptedDriver([[0, OPEN]]), CLOSED, 60, 20, 5)).toEqual(OPEN);
  });

  it("gives the observation that disagrees when the client changes after the hold starts and stays changed", async () => {
    expect(await settled(scriptedDriver([[0, CLOSED], [10, OPEN]]), CLOSED, 100, 200, 5)).toEqual(OPEN);
  });
});

describe("the traces of C013", () => {
  it("read the text of a failed sequence as steps, with a settle at the end of each step", () => {
    expect(parseSequence("close, settle, subscribe, close, settle")).toEqual([[{ call: "close" }], [{ call: "subscribe" }, { call: "close" }]]);
    expect(parseSequence("connect, pause 50 ms, close, settle")).toEqual([[{ call: "connect" }, { pause: 50 }, { call: "close" }]]);
    expect(() => parseSequence("close")).toThrow("does not end with settle");
    expect(() => parseSequence("settle")).toThrow("a step with no items");
    expect(() => parseSequence("")).toThrow();
  });

  it("give the time of the last change when the client agrees with the model at the end, and -1 when it does not", () => {
    const closed = "state closed, 0 sessions on the peer";
    const open = "state open, 1 session on the peer";
    expect(settleTime([{ atMs: 0, observation: closed }], closed)).toBe(0);
    expect(settleTime([{ atMs: 0, observation: closed }, { atMs: 40, observation: open }, { atMs: 1200, observation: closed }], closed)).toBe(1200);
    expect(settleTime([{ atMs: 0, observation: closed }, { atMs: 40, observation: open }], closed)).toBe(-1);
    expect(settleTime([], closed)).toBe(-1);
  });

  it("record a client that agrees with the model for a short time, opens late, and closes again", async () => {
    // A fake client: a subscribe opens a session 30 ms later, and a close ends it 60 ms after the open.
    let observation: LifecycleObservation = { state: "open", peerSessions: 1 };
    const timers: NodeJS.Timeout[] = [];
    const driver: LifecycleDriver = {
      call: (call) => {
        if (call === "close") {
          if (observation.state === "open") observation = { state: "closed", peerSessions: 0 };
          else timers.push(setTimeout(() => (observation = { state: "closed", peerSessions: 0 }), 90));
        } else timers.push(setTimeout(() => (observation = { state: "open", peerSessions: 1 }), 30));
      },
      observe: () => observation,
      dispose: async () => {
        for (const timer of timers) clearTimeout(timer);
      },
    };
    const target: LifecycleTarget = {
      id: "fake/client",
      package: "fake",
      version: "0.0.0",
      cells: [],
      run: () => Promise.reject(new Error("The fake has no cells.")),
      sequence: { calls: ["subscribe", "close"], detail: "a fake", open: () => Promise.resolve(driver) },
    };
    const trace = await traceSequence(target, "close, settle, subscribe, close, settle", { runs: 1, watchMs: 300, everyMs: 5 });
    expect(trace.error).toBe(undefined);
    const [first, second] = trace.runs[0] ?? [];
    expect(first?.settledMs).toBe(0);
    expect(second?.changes.map((one) => one.observation)).toEqual([
      "state closed, 0 sessions on the peer",
      "state open, 1 session on the peer",
      "state closed, 0 sessions on the peer",
    ]);
    // The close comes from a timer of 90 ms. A timer of Node can fire up to 1 ms early against the clock of the trace,
    // and CI run 46827129214 measured 89 ms. The bound of 80 ms is later than the open at 30 ms, with a margin.
    expect(second?.settledMs).toBeGreaterThanOrEqual(80);
  });

  it("give an error for a target with no sequence driver", async () => {
    const target: LifecycleTarget = { id: "fake/cells", package: "fake", version: "0.0.0", cells: [], run: () => Promise.reject(new Error("none")) };
    expect((await traceSequence(target, "close, settle")).error).toBe("The target has no sequence driver.");
  });
});

/**
 * The sequences that failed in CI only, with the targets that replay them and the tracker item of each. The trace of each run
 * goes to the report `c013-traces`. Thus the report shows the time from the calls to the agreement of each build with the model.
 */
const TRACED_SEQUENCES: readonly { readonly item: string; readonly sequence: string; readonly targets: readonly string[] }[] = [
  { item: "W26-R45", sequence: "close, settle, subscribe, close, settle", targets: ["aws-amplify/realtime", "aws-amplify-c08112f/realtime", "aws-amplify-4.10.3/realtime"] },
];

describe.runIf(rigEnabled)("the traces of the sequences of C013 that failed in CI only", () => {
  it("replay each sequence on each of its targets, and each run opens", async () => {
    const traces: (SequenceTrace & { readonly item: string })[] = [];
    for (const one of TRACED_SEQUENCES) {
      for (const id of one.targets) {
        const target = lifecycleTargets.find((candidate) => candidate.id === id);
        if (target === undefined) throw new Error(`The trace of ${one.item} names no lifecycle target "${id}".`);
        traces.push({ item: one.item, ...(await traceSequence(target, one.sequence)) });
      }
    }
    writeReport(traces, "c013-traces");
    for (const trace of traces) {
      const times = trace.runs.map((run) => run.map((step) => step.settledMs).join(" "));
      console.log(`${trace.item} ${trace.target}: the settle time of each step in ms, for each run: ${times.join(" | ")}`);
    }
    expect(traces.filter((one) => one.error !== undefined).map((one) => `${one.target}: ${String(one.error)}`)).toEqual([]);
  }, 600_000);
});

// The sweep over the clients of the rig. sweeps.ts has the finding of each case that fails.
describeSweep(CLASS_ID, "early-close", earlyCloseTargets);
describeSweep(CLASS_ID, "phase-call", phaseCallTargets);
