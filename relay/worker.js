// Tape chat 専用の中継（Cloudflare Worker ＋ Durable Object）。中身は core.js（jeni の中継と同じ作り）
import {init, handle} from "./core.js";
const INFO = {name: "Tape chat relay", description: "Tape chat の記録だけを置く中継（だれでも同じものを立てられます）", supported_nips: [1, 9, 11], software: "https://github.com/nndahedeyo/recapp", limitation: {max_message_length: 131072, max_subscriptions: 20, max_limit: 500}};
export class Relay {
  constructor(ctx) { this.ctx = ctx; this.sql = ctx.storage.sql; init(this.sql); }
  async fetch(req) {
    if (req.headers.get("upgrade") !== "websocket") {
      if ((req.headers.get("accept") || "").includes("application/nostr+json")) return new Response(JSON.stringify(INFO), {headers: {"content-type": "application/nostr+json", "access-control-allow-origin": "*"}});
      return new Response("Tape chat relay", {headers: {"content-type": "text/plain; charset=utf-8"}});
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server); server.serializeAttachment({subs: {}, m: 0, n: 0});
    return new Response(null, {status: 101, webSocket: client});
  }
  port(ws) { return {send: s => ws.send(s), att: () => ws.deserializeAttachment() || {subs: {}}, save: a => ws.serializeAttachment(a)}; }
  async webSocketMessage(ws, msg) {
    if (typeof msg !== "string") return;
    await handle(this.sql, msg, this.port(ws), () => this.ctx.getWebSockets().map(w => this.port(w)));
  }
  webSocketClose(ws, code) { try { ws.close(code, "bye"); } catch (e) {} }
  webSocketError(ws) { try { ws.close(1011, "error"); } catch (e) {} }
}
export default { fetch(req, env) { return env.RELAY.get(env.RELAY.idFromName("main")).fetch(req); } };
