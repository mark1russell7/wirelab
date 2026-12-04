/**
 * The worker of the `partysocket` cases of C014 for the runtimes `browser` and `react-native`. `partysocket` reads its
 * runtime once, when its module loads. So the worker changes one global, loads `partysocket/ws`, and puts the global
 * back. A worker has its own globals and its own modules, so the other targets do not see the change.
 */
import { parentPort, workerData } from "node:worker_threads";
import { partysocketEvents, type PartyClass, type TerminalWorkerInput, type TerminalWorkerMessage, type WorkerRuntime } from "../targets/terminal-peer.ts";

/**
 * This function loads `partysocket/ws` with the globals of `runtime`. With no global `process`, `partysocket` takes the
 * runtime of a browser. With a `navigator` whose `product` is "ReactNative", it takes the runtime of React Native.
 */
async function load(runtime: WorkerRuntime): Promise<PartyClass> {
  const name = runtime === "browser" ? "process" : "navigator";
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  if (descriptor?.configurable !== true) throw new Error(`The worker cannot change the global ${name}.`);
  if (runtime === "browser") Reflect.deleteProperty(globalThis, "process");
  else Object.defineProperty(globalThis, "navigator", { value: { product: "ReactNative" }, configurable: true });
  try {
    return (await import("partysocket/ws")).default;
  } finally {
    Object.defineProperty(globalThis, name, descriptor);
  }
}

const input = workerData as TerminalWorkerInput;
const port = parentPort;
if (port === null) throw new Error("The worker of C014 has no parent port.");

/** This function sends one message to the parent. */
const send = (message: TerminalWorkerMessage): void => port.postMessage(message);

try {
  const Client = await load(input.runtime);
  send({ kind: "events", events: await partysocketEvents(Client, input.script) });
} catch (error) {
  send({ kind: "failed", message: error instanceof Error ? error.message : String(error) });
}
port.close();
