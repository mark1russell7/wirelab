/**
 * The scenarios of C008 for the `WebSocketProvider` of `ethers`. The peer answers each request, and then sends one
 * frame. The documented outcome of a frame that the provider cannot use is an `error` event of the provider (ethers
 * #4051). The documented outcome of a valid subscription message is a `block` event.
 */
import { WebSocketProvider } from "ethers";
import type { WebSocket } from "ws";
import type { PeerAddress } from "../peer-route.ts";
import { settleWithin, startWsPeer } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The frame that the peer sends after the reply to the first request of the method `after`. */
interface PeerScript {
  readonly after: "eth_chainId" | "eth_subscribe";
  readonly frame: string;
}

/** This function gives the reply of the peer to a request: the chain id 1, the subscription id 0x1, or the block 0x10. */
function resultOf(method: string): string {
  if (method === "eth_chainId") return "0x1";
  if (method === "eth_subscribe") return "0x1";
  return "0x10";
}

/** This function starts a peer that answers each JSON-RPC request, and sends `script.frame` once after its trigger. */
function startPeer(script: PeerScript): Promise<PeerAddress> {
  return startWsPeer((socket: WebSocket) => {
    let sent = false;
    socket.on("message", (data) => {
      const request = JSON.parse(String(data)) as { readonly id: number; readonly method: string };
      socket.send(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: resultOf(request.method) }));
      if (!sent && request.method === script.after) {
        sent = true;
        setTimeout(() => socket.send(script.frame), 20);
      }
    });
  });
}

/**
 * This function connects a provider to a peer that sends `frame` after the reply of `eth_chainId`, and gives the first
 * `error` event of the provider.
 */
async function afterChainId(frame: string): Promise<EscapeOutcome> {
  const peer = await startPeer({ after: "eth_chainId", frame });
  const provider = new WebSocketProvider(`ws://${peer.authority}`);
  return settleWithin(2_000, (settle) => {
    void provider.on("error", (error: unknown) => {
      settle(`error event: ${(error as { readonly code?: string }).code ?? String(error)}`);
      void provider.destroy();
    });
  });
}

/**
 * This function subscribes a provider to new blocks on a peer that sends `frame` after the reply of `eth_subscribe`. It
 * gives the first `block` event or the first `error` event of the provider.
 */
async function afterSubscribe(frame: string): Promise<EscapeOutcome> {
  const peer = await startPeer({ after: "eth_subscribe", frame });
  const provider = new WebSocketProvider(`ws://${peer.authority}`);
  return settleWithin(2_000, (settle) => {
    const end = (outcome: string): void => {
      settle(outcome);
      void provider.destroy();
    };
    void provider.on("error", (error: unknown) => end(`error event: ${(error as { readonly code?: string }).code ?? String(error)}`));
    void provider.on("block", (block: number) => end(`block event ${String(block)}`));
  });
}

/** A subscription message with the result of the block 0x10. */
const BLOCK_MESSAGE = JSON.stringify({ jsonrpc: "2.0", method: "eth_subscription", params: { subscription: "0x1", result: { number: "0x10" } } });

/** The scenarios of the target `ethers/websocket`. */
export const scenarios: EscapeScenarios = {
  "reply-unknown-id": () => afterChainId(JSON.stringify({ jsonrpc: "2.0", id: 999, result: "0x0" })),
  "frame-not-json": () => afterChainId("this frame is not JSON"),
  "subscription-valid": () => afterSubscribe(BLOCK_MESSAGE),
  "subscription-no-params": () => afterSubscribe(JSON.stringify({ jsonrpc: "2.0", method: "eth_subscription" })),
};
