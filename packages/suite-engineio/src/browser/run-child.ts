/// <reference lib="dom" />
/**
 * The start of a client in its own page. In the browser mode, this module takes the place of `run-child.ts`. An
 * uncaught error of the client goes to the window of a frame, not to the window of the test.
 */
import type { ChildRecords, ChildReport, ChildSettings, ChildTimes } from "../child-client.ts";

/** The time in ms that the frame of a client gets after its own limit. */
const childMarginMs = 10_000;

/** This function starts a client of one transport in a frame, on the server at `url`. It gives the report of the frame. */
export async function runChild(url: string, transport: { readonly name: string }, times: ChildTimes = {}): Promise<ChildReport> {
  const settings: ChildSettings = { url, transport: transport.name, limitMs: times.limitMs ?? 5_000, settleMs: times.settleMs ?? 1_000 };
  const frame = document.createElement("iframe");
  const script = new URL("./child-page.ts", import.meta.url);
  frame.srcdoc = `<!doctype html><title>client</title><script type="module" src="${script.href}"></script>`;
  frame.name = JSON.stringify(settings);
  const done = new AbortController();
  try {
    const records = await new Promise<ChildRecords>((resolve, reject) => {
      addEventListener(
        "message",
        (event: MessageEvent<ChildRecords>) => {
          if (event.source === frame.contentWindow) resolve(event.data);
        },
        { signal: done.signal },
      );
      const timer = setTimeout(() => reject(new Error("The client page gave no report.")), settings.limitMs + childMarginMs);
      done.signal.addEventListener("abort", () => clearTimeout(timer));
      document.body.append(frame);
    });
    return { ...records, code: null, stderr: "" };
  } finally {
    done.abort();
    frame.remove();
  }
}
