/**
 * A target binds the rig to one client of one package. The rig gives a target the bytes of a hostile peer, and the
 * target gives the outcome that the caller of the client sees.
 */
import type { ScriptedReply } from "@mark1russell7/rigor-testkit/http";
import type { FramedStream } from "../cuts.ts";
import type { AfterEndRule, Outcome } from "../outcome.ts";

export type { AfterEndRule } from "../outcome.ts";

/** A target of the format `length-prefixed-envelope`. */
export interface EnvelopeTarget {
  /** The id of the target: the package and the call, for example `connect-web/connect-stream`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** This function gives a valid stream of the protocol of the target. The last frame is the end marker when the protocol has one. */
  stream(): FramedStream;
  /**
   * The rule of the protocol for a frame after the end marker. No value means that the protocol has no end marker, or
   * no rule for a frame after it. The probe of C016 examines only a target with a rule.
   */
  readonly afterEnd?: AfterEndRule;
  /** This function sends `bytes` to the client as one whole response and gives the outcome of the call. */
  run(bytes: Uint8Array): Promise<Outcome>;
}

/** The protocols of a reply target. */
export type ReplyProtocol = "connect" | "grpc" | "grpc-web" | "graphql-over-http" | "json-rpc" | "postgrest" | "pusher";

/** The kinds of call of a reply target. */
export type CallKind = "unary" | "stream";

/**
 * The options of the caller for one call of a reply target. A target that takes an option applies it through the API
 * of its client. The probe of C046 uses them, and it starts its cases only on the targets that take them.
 */
export interface CallOptions {
  /** The timeout of the call in ms, through the timeout option of the client. */
  readonly timeoutMs?: number;
  /** The caller aborts the call through its abort signal this number of ms after the start of the call. */
  readonly abortAfterMs?: number;
}

/**
 * A target that takes one whole HTTP response: the status, the fields and the body. The probes of the error classes
 * use it, because an error of these protocols is in the status, the fields or the trailers. A target of a WebSocket
 * protocol takes the body as the first frame of the server.
 */
export interface ReplyTarget {
  /** The id of the target: the package and the call, for example `connect-web/connect-unary`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The protocol of the call. */
  readonly protocol: ReplyProtocol;
  /** The kind of the call. */
  readonly call: CallKind;
  /**
   * This function sends `reply` to the client as the response of one call and gives the outcome of the call. The call
   * uses the options `call` of the caller. A target that does not take an option ignores it.
   */
  reply(reply: ScriptedReply, call?: CallOptions): Promise<Outcome>;
}

/**
 * A target that puts one key into one table of a client: a name that comes from the peer or from the app. The probe of
 * C001 compares the outcome of a key of `Object.prototype` with the outcome of a random unknown key.
 */
export interface KeyTarget {
  /** The id of the target: the package and the table, for example `stompjs/receipt`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The table of the key: a value of the dimension `table` of C001. */
  readonly table: string;
  /** The phase of the key: a value of the dimension `phase` of C001. */
  readonly phase: string;
  /** This function puts `key` into the table, operates the client and gives the outcome. */
  run(key: string): Promise<Outcome>;
}

/**
 * The two inputs of a cause target. `reference`: a failure that the client reports with its real cause. `trigger`: the
 * same failure in the form of the finding.
 */
export type CauseInput = "reference" | "trigger";

/**
 * A target that makes one failure of a client in two forms. The probe of C003 compares the error of the trigger with
 * the error of the reference. The class and the code of the two errors must be equal.
 */
export interface CauseTarget {
  /** The id of the target: the package and the failure, for example `mqtt/end-before-connect`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The state of the client at the failure: a value of the dimension `state` of C003. */
  readonly state: string;
  /** The step that replaces the cause: a value of the dimension `step` of C003. */
  readonly step: string;
  /** The failure of the reference, in words. */
  readonly reference: string;
  /** The failure of the trigger, in words. */
  readonly trigger: string;
  /** This function makes the failure in the form `input` and gives the outcome that the caller sees. */
  run(input: CauseInput): Promise<Outcome>;
}

/** The kind of outcome that the rule of a protocol gives for one reply of the peer. */
export type ExpectedKind = "value" | "error";

/** The outcome of one run of a wire target, and the packets that the peer got. */
export interface WireRun {
  /** The outcome that the caller sees. */
  readonly outcome: Outcome;
  /** The packets of the peer that the target records, as short words, for example `subscribe a`. */
  readonly wire: readonly string[];
}

/** The result and the packets that the rule of a protocol gives for one reply of the peer. */
export interface WireRule {
  readonly kind: ExpectedKind;
  readonly wire: readonly string[];
}

/**
 * A target that compares the result that the caller gets with the packets on the wire. The probe of C032 starts the
 * reference and the trigger, and compares each run with the rule of the protocol for its reply.
 */
export interface WireTarget {
  /** The id of the target: the package and the call, for example `mqtt/unsuback-failure`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The call of the case: a value of the dimension `call` of C032. */
  readonly call: string;
  /** The reply of the trigger: a value of the dimension `reply` of C032. */
  readonly reply: string;
  /** The reply of the reference, in words. The client handles it correctly. */
  readonly reference: string;
  /** The reply of the trigger, in words. */
  readonly trigger: string;
  /** This function gives the rule of the protocol for the reply `input`. */
  rule(input: CauseInput): WireRule;
  /** This function makes the peer send the reply `input`, and gives the outcome and the packets. */
  run(input: CauseInput): Promise<WireRun>;
}

/** The places of an end that a session target makes: the values of the dimension `after` of C016. */
export type SessionAfter = "end-of-stream frame" | "second end-of-stream" | "completion of the peer" | "local close()";

/** The kinds of the item after the end: the values of the dimension `frame` of C016. */
export type SessionFrame = "data" | "trailer" | "message batch" | "control frame";

/** The direction of the item after the end. `inbound`: from the peer to the caller. `outbound`: from the caller to the peer. */
export type Direction = "inbound" | "outbound";

/** One case of a session target: one end, and one item after it. */
export interface SessionCase {
  readonly after: SessionAfter;
  readonly frame: SessionFrame;
  readonly direction: Direction;
  /** A short text that tells this case from the other cases with the same values, for example the transport. */
  readonly variant: string;
}

/**
 * The record of one run of a session case. The target marks each item of the case after the end. Thus the record
 * tells the items of the valid session from the items after the end.
 */
export interface SessionRun {
  /**
   * The items of the valid session that crossed: to the caller for `inbound`, to the peer for `outbound`. A run with
   * no item here shows a fault of the rig, not of the client.
   */
  readonly before: readonly string[];
  /** The items after the end that crossed. The protocol lets no item cross after its end. */
  readonly after: readonly string[];
}

/**
 * A target of a session protocol: a client or a server that stays open, with a peer that the rig scripts. The probe of
 * C016 gives each case of the target, and the target starts the session and records the items.
 */
export interface SessionTarget {
  /** The id of the target: the package and the role, for example `graphql-ws/server`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The format of the protocol in the catalog. */
  readonly format: "json-ws" | "text-frame-headers" | "socket-lifecycle";
  /** The cases of the target, in order. */
  readonly cases: readonly SessionCase[];
  /** This function starts one case and gives its record. */
  run(one: SessionCase): Promise<SessionRun>;
}

/** The state of a client at the end of a lifecycle cell. */
export type LifecycleState = "open" | "connecting" | "closed";

/** One cell of the probe of C013: a call (a value of the dimension "call") in a phase (a value of the dimension "phase"). */
export interface LifecycleCell {
  /** The call or the peer event of the cell. */
  readonly call: string;
  /** The phase of the connection when the call occurs. */
  readonly phase: string;
  /** The cell is a control: the client gives the result of the model there. */
  readonly control?: boolean;
  /** The text of the cell: the setup and the call. */
  readonly detail: string;
}

/** What the rig sees at the end of a cell, after the client settles. */
export interface LifecycleObservation {
  /** The state of the client. */
  readonly state: LifecycleState;
  /** The number of live sessions of the client on the peer. */
  readonly peerSessions: number;
  /** A send of the application after the call reached the peer. Only a cell with a send gives it. */
  readonly delivered?: boolean | undefined;
  /** The states that the client itself reports, in their order. Only a cell of C011 gives them. */
  readonly reported?: readonly string[] | undefined;
}

/**
 * A target of the probe of C013: a client with a peer that the rig scripts. The target puts the client in the phase of a
 * cell, makes the call, waits for the client to settle, and gives the observation.
 */
export interface LifecycleTarget {
  /** The id of the target: the package and the API, for example `partysocket/ws`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The cells of the target, in order. */
  readonly cells: readonly LifecycleCell[];
  /** This function starts one cell and gives its observation. */
  run(cell: LifecycleCell): Promise<LifecycleObservation>;
  /** The random sequences of the target. A target that only examines the fix of a cell can have no sequences. */
  readonly sequence?: LifecycleSequence;
}

/**
 * The random sequences of calls of a lifecycle target. The probe of C013 makes the calls and the peer events of a
 * sequence with short pauses between them. Thus each call can come during a transition.
 */
export interface LifecycleSequence {
  /** The calls and the peer events of a sequence: values of the dimension "call". */
  readonly calls: readonly string[];
  /** The text of the setup. */
  readonly detail: string;
  /**
   * The maximum time in ms for the client to agree with the model after a step. The default is 1500 ms. A client with a
   * documented delay, for example a close 1 s after the last unsubscribe, needs more.
   */
  readonly settleMs?: number;
  /** This function starts a peer and a client, and gives the driver when the client is open. */
  open(): Promise<LifecycleDriver>;
}

/** A client of a lifecycle target and its peer, for the random sequences of C013. */
export interface LifecycleDriver {
  /** This function makes one call or one peer event, with no wait for the client. */
  call(call: string): void;
  /** This function gives the state of the client and the sessions on the peer at the time of the read. */
  observe(): LifecycleObservation;
  /** This function ends the client and the peer. */
  dispose(): Promise<void>;
}

/**
 * One case of the probe of C054: a module that the docs or the runtime of the package accept. The probe type-checks the
 * module with `skipLibCheck` off. The types agree with the runtime only when the module compiles.
 */
export interface TypeCase {
  /** The fault of the case: a value of the dimension "fault" of C054. */
  readonly fault: string;
  /** The case is a control: the types of the package accept its module. */
  readonly control?: boolean;
  /** The text of the case: the call and the source that accepts it, the docs or the runtime. */
  readonly detail: string;
  /** The libraries of the check. The default is `es2023` and `dom`. */
  readonly lib?: readonly string[];
  /** The module resolution of the check. The default is `nodenext`. */
  readonly resolution?: "nodenext" | "bundler";
  /** The type packages of the check, for example `node`. The default is none. */
  readonly types?: readonly string[];
  /** The package of the case, when the rig does not install it by its own name. The check links its folder beside the module of the case. */
  readonly link?: string;
  /** The runtime probe of a value case: it gives the value that the runtime gives for the expression of the case. */
  readonly observe?: () => Promise<unknown>;
  /** This function gives the module of the case. Its argument is the TypeScript literal of the observed value. */
  source(observed: string): string;
}

/** A target of the probe of C054: a package and the cases of its types. */
export interface TypeTarget {
  /** The id of the target: the package and the area of its types, for example `partysocket/types`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The cases of the target, in order. */
  readonly cases: readonly TypeCase[];
}

/** What a scenario of the probe of C008 gives: the scenario reached a documented outcome, and the text of that outcome. */
export interface EscapeOutcome {
  /** The call settled, or the client gave its documented error event. */
  readonly settled: boolean;
  /** The text of the outcome, for example `rejected TimeoutError` or `error event`. */
  readonly outcome: string;
  /** The escapes that the scenario recorded out of its worker, for example on a page of a browser. */
  readonly escapes?: readonly string[];
  /**
   * The count of the runs of a timer callback of the library after the failure or the close that must clear the timer.
   * Only a scenario of C004 gives this count.
   */
  readonly lateCallbacks?: number;
}

/** The scenarios of a module of the probe of C008, by name. Each scenario starts a peer and a client, and gives its outcome. */
export type EscapeScenarios = Readonly<Record<string, () => Promise<EscapeOutcome>>>;

/** One case of the probe of C008: a malformed or failed input in a phase, on a transport. */
export interface EscapeCase {
  /** The input of the case: a value of the dimension "input" of C008. */
  readonly input: string;
  /** The phase of the case: a value of the dimension "phase" of C008. */
  readonly phase: string;
  /** The transport of the case: a value of the dimension "transport" of C008. */
  readonly transport: string;
  /** The case is a control: a valid input on the same path gives its outcome with no escape. */
  readonly control?: boolean;
  /** The text of the case. */
  readonly detail: string;
  /** The name of the scenario in the module of the target. */
  readonly scenario: string;
}

/**
 * A target of the probe of C008. Its scenarios are in their own module, because the probe starts each case in a new
 * worker. There, an uncaught exception or an unhandled rejection does not stop the test.
 */
export interface EscapeTarget {
  /** The id of the target, for example `viem/ipc`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The URL of the module that exports `scenarios` of the type `EscapeScenarios`. */
  readonly module: string;
  /** The cases of the target, in order. */
  readonly cases: readonly EscapeCase[];
}

/** One case of the probe of C004: a timer of a phase, and the trigger that must clear it. */
export interface DrainCase {
  /** The phase of the case: a value of the dimension "phase" of C004. */
  readonly phase: string;
  /** The timer of the case: a value of the dimension "timer" of C004. */
  readonly timer: string;
  /** The trigger of the case: a value of the dimension "trigger" of C004. */
  readonly trigger: string;
  /** The case is a control: the same client on a path that clears each timer. */
  readonly control?: boolean;
  /** The text of the case. */
  readonly detail: string;
  /** The name of the scenario in the module of the target. */
  readonly scenario: string;
}

/**
 * A target of the probe of C004. Each scenario of its module starts a peer and a client, starts the trigger, and then
 * stops its peer. The settled outcome tells that the trigger resolved.
 */
export interface DrainTarget {
  /** The id of the target, for example `sockjs-client/info`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The URL of the module that exports `scenarios` of the type `EscapeScenarios`. */
  readonly module: string;
  /** The cases of the target, in order. */
  readonly cases: readonly DrainCase[];
}

/** One case of the probe of C007: a call that is pending when its request drops or its connection ends. */
export interface SettleCase {
  /** The call of the case: a value of the dimension "call" of C007. */
  readonly call: string;
  /** The cause of the case: a value of the dimension "cause" of C007. */
  readonly cause: string;
  /** The phase of the case: a value of the dimension "phase" of C007. */
  readonly phase: string;
  /** The case is a control: the same call on a path where the client settles it. */
  readonly control?: boolean;
  /** The text of the case. */
  readonly detail: string;
  /** The name of the scenario in the module of the target. */
  readonly scenario: string;
}

/**
 * A target of the probe of C007. Each scenario of its module starts a peer and a client, makes the call, and waits
 * for the call until its limit. The settled outcome tells that the call resolved or rejected.
 */
export interface SettleTarget {
  /** The id of the target, for example `mqtt/topic-alias`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The URL of the module that exports `scenarios` of the type `EscapeScenarios`. */
  readonly module: string;
  /** The cases of the target, in order. */
  readonly cases: readonly SettleCase[];
}

/**
 * The source of one decode: the bytes in memory, or the HTTP response of a scripted peer. The response body comes from
 * the socket in pieces, so the decoder reads it with its streaming reader.
 */
export type DecodeSource = Uint8Array | Promise<Response>;

/** The decoders of a module of a decode target: each one gives the values of the source as text, or throws. */
export type Decoders = Readonly<Record<string, (source: DecodeSource) => readonly string[] | Promise<readonly string[]>>>;

/** One crafted input of a decode target: the name of its variant and its bytes. */
export interface CraftedInput {
  readonly variant: string;
  readonly bytes: Uint8Array;
}

/**
 * A target of the decode probes (C020 and C021). The target makes a valid input and crafted inputs for the cells of the
 * matrix of the class. A decoder of its module reads each input in a worker with a limit of time and memory.
 */
export interface DecodeTarget {
  /** The id of the target, for example `apache-arrow/ipc-regions`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The URL of the module that exports `decoders` of the type `Decoders`. */
  readonly module: string;
  /** The name of the decoder in the module. */
  readonly decoder: string;
  /** This function gives the valid input of a cell, the control of the crafted inputs. */
  valid(cell: Readonly<Record<string, string>>): Uint8Array;
  /** This function gives the crafted inputs of a cell. An empty list tells that the format has no such field. */
  crafted(cell: Readonly<Record<string, string>>): readonly CraftedInput[];
}

/**
 * One case of a value probe (C025 and C053): one call of the package in the process, and the values that a correct
 * call gives. The probe of the class judges the outcome of the call against these values.
 */
export interface ValueCase {
  /** The values of the dimensions of the class. Each value is a value of the catalog. */
  readonly dims: Readonly<Record<string, string>>;
  /** The text of the case, for a report. Its first part is the cell, so an arm can cover the cell. */
  readonly detail: string;
  /** A control case gives a valid input. A fail of a control shows a fault of the rig, not of the target. */
  readonly control?: boolean;
  /** The values that a correct call gives, as text. */
  readonly expected: readonly string[];
  /** This function makes the call and gives its outcome. */
  run(): Promise<Outcome>;
}

/** A target of a value probe: a package and the cases of one class. */
export interface ValueTarget {
  /** The id of the target: the package and the area of the calls, for example `dns-packet/codec`. */
  readonly id: string;
  /** The npm name of the package. */
  readonly package: string;
  /** The version of the package that the workspace installs. */
  readonly version: string;
  /** The cases of the target, in order. */
  readonly cases: readonly ValueCase[];
}
