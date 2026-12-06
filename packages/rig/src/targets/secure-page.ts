/**
 * The targets of C050. A client decides if a page on `https` can connect to a URL with no TLS. The Secure Contexts
 * spec trusts loopback addresses, `localhost` and the names under `.localhost`. Thus Mixed Content does not block them.
 * Each case has a URL of a public finding of the class.
 *
 * `sockjs-client` is a browser library. It reads `location` of the page one time, when it loads. Each case starts in
 * Node with a stub of `location`: a page on `https`. The stub has only the 2 fields that the constructor reads.
 * The constructor starts the request of `/info` on a timer. Each case holds the timers, so no request starts and no
 * verdict depends on the wall time.
 */
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The page of each case: the page of the public repro of F0093. */
export const PAGE_HREF = "https://app.example/";

/** The host of a case: a value of the dimension `host` of C050, or a public host with no value. */
type Host = "localhost" | "*.localhost" | "loopback IPv4" | "loopback IPv6" | "hosts next to a loopback or private range" | "a public host";

/** The decision of the client for a URL: it connects, or it throws `SecurityError`. */
export type Decision = "allowed" | "SecurityError";

/** A constructor of `sockjs-client` with only the parts that the cases use. */
type SockJsConstructor = new (url: string) => { close(): void };

/** The fields of one case of C050. A bad case gives a URL of the finding. A control gives a URL that the client decides correctly. */
interface SecureCase {
  readonly host: Host;
  readonly url: string;
  /** The decision of the Secure Contexts and Mixed Content rules. */
  readonly expected: Decision;
  /** A control case. Each other case is a bad case. */
  readonly control?: true;
}

/** This function gives the line of the decision for `url`. */
export function decisionLine(url: string, decision: string): string {
  return `${url} from a page on https: ${decision}`;
}

/** The loader of `sockjs-client` on the page stub. The module loads one time, so each case uses the same copy. */
let loaded: Promise<SockJsConstructor> | undefined;

/**
 * This function loads `sockjs-client` with a stub of `location` for a page on `https`. The module keeps the stub. Then
 * the function puts back the old `location` of the process.
 */
function loadOnSecurePage(): Promise<SockJsConstructor> {
  loaded ??= (async (): Promise<SockJsConstructor> => {
    const old = Object.getOwnPropertyDescriptor(globalThis, "location");
    // The constructor reads `protocol` for the check, and `href` for the origin. The stub has no other field.
    Object.defineProperty(globalThis, "location", { value: { protocol: "https:", href: PAGE_HREF }, configurable: true, writable: true });
    try {
      const module = (await import("sockjs-client")) as unknown as { default: SockJsConstructor };
      return module.default;
    } finally {
      if (old === undefined) Reflect.deleteProperty(globalThis, "location");
      else Object.defineProperty(globalThis, "location", old);
    }
  })();
  return loaded;
}

/** A timer that does not start at any time. It has the methods of a timer of Node that a client can use. */
interface HeldTimer {
  ref(): HeldTimer;
  unref(): HeldTimer;
  hasRef(): boolean;
}

/**
 * This function replaces `setTimeout` and `clearTimeout` with timers that do not start. It gives the function that
 * puts back the real timers. A held timer of the client does not start after that.
 */
export function holdTimers(): () => void {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const held = new WeakSet<object>();
  const holdTimeout = (): HeldTimer => {
    const timer: HeldTimer = { ref: () => timer, unref: () => timer, hasRef: () => false };
    held.add(timer);
    return timer;
  };
  const clearHeld = (timer: unknown): void => {
    if (typeof timer === "object" && timer !== null && held.has(timer)) return;
    real.clearTimeout(timer as Parameters<typeof clearTimeout>[0]);
  };
  Object.assign(globalThis, { setTimeout: holdTimeout, clearTimeout: clearHeld });
  return () => {
    Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout });
  };
}

/**
 * This function makes a client of `sockjs-client` for `url` on the page stub, and closes it at once. It gives the
 * line of the decision. Another error of the constructor goes to the outcome of the case.
 */
export async function decide(url: string): Promise<string[]> {
  const SockJS = await loadOnSecurePage();
  const restore = holdTimers();
  try {
    try {
      const client = new SockJS(url);
      client.close();
      return [decisionLine(url, "allowed")];
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("SecurityError")) return [decisionLine(url, "SecurityError")];
      throw error;
    }
  } finally {
    restore();
  }
}

/** This function makes one case of C050. Its detail starts with the host of the case. */
function secureCase(one: SecureCase): ValueCase {
  return {
    dims: one.host === "a public host" ? {} : { host: one.host },
    detail: `${one.host} | ${one.url}`,
    ...(one.control === undefined ? {} : { control: true }),
    expected: [decisionLine(one.url, one.expected)],
    run: () => outcomeOf(() => decide(one.url), LIMIT_MS),
  };
}

/**
 * The target `sockjs-client/secure-page`. On a page on `https`, `sockjs-client` 1.6.1 throws `SecurityError` for each
 * `http` URL except `127.0.0.0/8` and `[::1]`. Thus it refuses `localhost` and the names under `.localhost` (F0093).
 * The URLs come from the repro of sockjs/sockjs-client#645 and the tests of sockjs/sockjs-client#730.
 */
export const sockjsSecurePageTarget: ValueTarget = {
  id: "sockjs-client/secure-page",
  package: "sockjs-client",
  version: "1.6.1",
  cases: [
    secureCase({ host: "loopback IPv4", url: "http://127.0.0.1:3008/echo", expected: "allowed", control: true }),
    secureCase({ host: "loopback IPv6", url: "http://[::1]:3008/echo", expected: "allowed", control: true }),
    secureCase({ host: "a public host", url: "http://insecure.example:3008/echo", expected: "SecurityError", control: true }),
    secureCase({ host: "hosts next to a loopback or private range", url: "http://notlocalhost", expected: "SecurityError", control: true }),
    secureCase({ host: "hosts next to a loopback or private range", url: "http://localhost.example.com", expected: "SecurityError", control: true }),
    secureCase({ host: "hosts next to a loopback or private range", url: "http://localhostx", expected: "SecurityError", control: true }),
    secureCase({ host: "localhost", url: "http://localhost:3008/echo", expected: "allowed" }),
    secureCase({ host: "localhost", url: "http://LOCALHOST", expected: "allowed" }),
    secureCase({ host: "localhost", url: "http://localhost.", expected: "allowed" }),
    secureCase({ host: "*.localhost", url: "http://app.localhost:3008/echo", expected: "allowed" }),
    secureCase({ host: "*.localhost", url: "http://a.b.localhost:8080", expected: "allowed" }),
  ],
};

/** Each target of C050, in the order of the report. */
export const securePageTargets: readonly ValueTarget[] = [sockjsSecurePageTarget];
