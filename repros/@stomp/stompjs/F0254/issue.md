# Messages still come after forceDisconnect() or deactivate({ force: true })

**Version:** @stomp/stompjs 7.5.0. The branch `develop` has the same code.

One WebSocket message can hold more than one STOMP frame. The parser gives each frame of the message to the client in one loop. `_closeWebsocket()` replaces the `onmessage` handler of the socket, and `discardWebsocket()` ends the socket. Neither one stops a loop that already operates. So the callback of the subscription gets the other frames of that message after the close.

Code: [stomp-handler.ts L145-L161](https://github.com/stomp-js/stompjs/blob/f05a6387c4c2e7e9ee1fe0457a6c6e8e6845bdee/src/stomp-handler.ts#L145-L161)

## What the documentation says

The documentation of `deactivate` tells that `force: true` discards the WebSocket connection immediately. An app that frees its state after this call does not expect one more message.

## Output of the repro

The script is `repro.ts` in this folder. The server sends the messages `first` and `second` in one WebSocket message. The callback closes the client at `first`.

```text
messages after forceDisconnect(): ["second"]
messages after deactivate({ force: true }): ["second"]
BUG PRESENT
```

## A possible fix

```diff
diff --git a/src/stomp-handler.ts b/src/stomp-handler.ts
index 4c3a57e..44ba36b 100644
--- a/src/stomp-handler.ts
+++ b/src/stomp-handler.ts
@@ -97,6 +97,7 @@ export class StompHandler {
   private _pinger: Ticker | undefined;
   private _ponger: any;
   private _lastServerActivityTS: number;
+  private _closed: boolean = false;
 
   constructor(
     public _webSocket: IStompSocket,
@@ -145,6 +146,11 @@ export class StompHandler {
     const parser = new Parser(
       // On Frame
       rawFrame => {
+        // One WebSocket message can hold more frames after the one that closed
+        if (this._closed) {
+          return;
+        }
+
         const frame = FrameImpl.fromRawFrame(
           rawFrame,
           this._escapeHeaderValues,
@@ -371,11 +377,13 @@ export class StompHandler {
   }
 
   public _closeWebsocket() {
+    this._closed = true;
     this._webSocket.onmessage = () => {}; // ignore messages
     this._webSocket.close();
   }
 
   public discardWebsocket() {
+    this._closed = true;
     if (typeof this._webSocket.terminate !== 'function') {
       augmentWebsocket(this._webSocket, (msg: string) => this.debug(msg));
     }
```

With this patch on `develop`, our probe of this fault finds no late message. The test suite of the project did not run on this patch.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
