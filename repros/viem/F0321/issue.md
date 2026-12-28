# webSocket(): an exception in one onData gives an error to each subscription and closes the socket

**Version:** viem 2.58.0. 2.58.15 has the same code.

`onMessage` has one `try` block for `JSON.parse` and for `onResponse`. `onResponse` calls the `onData` of the app. When it throws, the client uses the exception as an error of the socket. The `onError` of each subscription gets the exception of the app, and the client closes the socket.

Code: [webSocket.ts L38-L48](https://github.com/wevm/viem/blob/viem@2.58.15/src/utils/rpc/webSocket.ts#L38-L48)

## What the specification says

The documentation gives no rule for an `onData` that throws. The [DOM standard](https://dom.spec.whatwg.org/#concept-event-listener-inner-invoke) has the rule in "inner invoke". When a listener throws, the browser reports the exception, and it then starts the next listener. With the patch, the native `WebSocket` applies this rule to the listener of `viem`.

## Output of the repro

The script is `repro.ts` in this folder. The first of two listeners throws at the message `a`, and the peer then sends `b`.

```text
closes of the socket: 1, onError of the second subscription: ["the app throws","The socket has been closed.\n\nURL: ws://127.0.0.1:PORT\n\nVersion: viem@2.58.0"]
second listener: [], reported exceptions: []
BUG PRESENT: the client used the exception of one onData as an error of the socket.
```

## A possible fix

```diff
diff --git a/src/utils/rpc/webSocket.ts b/src/utils/rpc/webSocket.ts
index 1891c13..8d91e09 100644
--- a/src/utils/rpc/webSocket.ts
+++ b/src/utils/rpc/webSocket.ts
@@ -39,12 +39,15 @@ export async function getWebSocketRpcClient(
         // ignore empty messages
         if (typeof data === 'string' && data.trim().length === 0) return
 
+        let _data: any
         try {
-          const _data = JSON.parse(data)
-          onResponse(_data)
+          _data = JSON.parse(data)
         } catch (error) {
           onError(error as Error)
+          return
         }
+        // An exception of the app is not an error of the socket.
+        onResponse(_data)
       }
 
       // Setup event listeners for RPC & subscription responses.
```

With the same change in the installed package, the repro shows no fault. The test suite of the project did not run on this patch.

Notes for the maintainers:

- The IPC transport is not part of this report.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
