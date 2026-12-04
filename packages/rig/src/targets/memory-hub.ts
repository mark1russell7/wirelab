/**
 * The negotiate of a hub connection of `@microsoft/signalr` for the value probes. The HTTP client answers each negotiate
 * in memory, so the connection opens a socket in memory and no request leaves the process.
 */
import { HttpClient, HttpResponse } from "@microsoft/signalr";

/**
 * An HTTP client for the hub connection that answers each negotiate with the WebSocket transport. The list `stateful`
 * gives the stateful reconnect of each negotiate in order, and its last value repeats.
 */
export class NegotiateClient extends HttpClient {
  /** The number of negotiates that the client answered. */
  negotiates = 0;
  private readonly stateful: readonly boolean[];

  constructor(stateful: readonly boolean[] = [true]) {
    super();
    this.stateful = stateful;
  }

  override send(): Promise<HttpResponse> {
    const useStatefulReconnect = this.stateful[Math.min(this.negotiates, this.stateful.length - 1)] === true;
    this.negotiates += 1;
    const body = {
      negotiateVersion: 1,
      connectionId: "rig",
      connectionToken: "rig-token",
      availableTransports: [{ transport: "WebSockets", transferFormats: ["Text", "Binary"] }],
      useStatefulReconnect,
    };
    return Promise.resolve(new HttpResponse(200, "OK", JSON.stringify(body)));
  }
}
