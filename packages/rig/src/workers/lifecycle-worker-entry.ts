/**
 * The worker of the lifecycle targets that run their client in a worker. It loads the module of the target. Then it starts
 * one cell and gives its observation, or it opens one sequence driver and gives an observation each 10 ms until its dispose.
 */
import { parentPort, workerData } from "node:worker_threads";
import { errorMessage } from "@mark1russell7/text";
import type { LifecycleParentMessage, LifecycleWorkerInput, LifecycleWorkerMessage, WorkerLifecycleModule } from "../targets/lifecycle-worker.ts";

const input = workerData as LifecycleWorkerInput;
const port = parentPort;
if (port === null) throw new Error("The lifecycle worker has no parent port.");

/** This function sends one message to the parent. */
const send = (message: LifecycleWorkerMessage): void => port.postMessage(message);

/** The time in ms between two observations of a sequence driver. */
const OBSERVE_MS = 10;

try {
  const target = (await import(input.module)) as WorkerLifecycleModule;
  if (input.kind === "cell") {
    const cell = target.cells[input.name];
    if (cell === undefined) throw new Error(`The module has no cell "${input.name}".`);
    send({ kind: "observation", observation: await cell() });
    port.close();
  } else {
    const open = target.sequences[input.name];
    if (open === undefined) throw new Error(`The module has no sequence "${input.name}".`);
    const driver = await open();
    send({ kind: "ready", observation: driver.observe() });
    const ticker = setInterval(() => send({ kind: "observation", observation: driver.observe() }), OBSERVE_MS);
    port.on("message", (message: LifecycleParentMessage) => {
      if (message.kind === "call") {
        try {
          driver.call(message.call);
        } catch (error) {
          send({ kind: "failed", message: `${message.call} threw: ${errorMessage(error)}` });
        }
        return;
      }
      clearInterval(ticker);
      void driver.dispose().finally(() => {
        send({ kind: "disposed" });
        port.close();
      });
    });
  }
} catch (error) {
  send({ kind: "failed", message: `The ${input.kind} "${input.name}" failed: ${errorMessage(error)}` });
  port.close();
}
