// 見張り（tools/watch.mjs）を、手元のまねの中継・置き場・ページで確かめる。外にはつながない。使い方: node tests/watch.unit.mjs
import http from "http"; import crypto from "crypto"; import {spawn} from "child_process"; import fs from "fs"; import os from "os"; import path from "path";
const log = []; const check = (l, c, x = "") => { if (!c) process.exitCode = 1; log.push((c ? "OK  " : "NG  ") + l + (c ? "" : "（" + x + "）")); };
// 小さな WebSocket の中継のまね（EOSE を返す・黙る）
function relayServer(mode) { const s = http.createServer(); s.on("upgrade", (req, sock) => {
  const acc = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + acc + "\r\n\r\n");
  sock.on("data", b => { if (mode !== "ok" || (b[0] & 15) !== 1) return; const len = b[1] & 127, mask = b.slice(2, 6), data = Buffer.from(b.slice(6, 6 + len).map((x, i) => x ^ mask[i % 4])); let m; try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (m[0] === "REQ") { const out = Buffer.from(JSON.stringify(["EOSE", m[1]])); sock.write(Buffer.concat([Buffer.from([0x81, out.length]), out])); } }); sock.on("error", () => {}); }); return s; }
const httpServer = fn => http.createServer(fn);
const listen = s => new Promise(r => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const r1 = await listen(relayServer("ok")), r2 = await listen(relayServer("ok")), r3 = await listen(relayServer("silent"));
const st = await listen(httpServer((q, s) => { s.statusCode = q.url === "/upload" ? 200 : 404; s.end(); })), sb = await listen(httpServer((q, s) => { s.statusCode = 503; s.end(); }));
const pg = await listen(httpServer((q, s) => { s.end("<title>Tape chat</title>"); }));
const html = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "w-")), "index.html"); fs.writeFileSync(html, `const RELAYS = ["ws://127.0.0.1:${r1}", "ws://127.0.0.1:${r3}"];\nconst STORES = ["http://127.0.0.1:${st}", "http://127.0.0.1:${sb}"];`);
const run = env => new Promise(res => { const c = spawn(process.execPath, ["tools/watch.mjs", html], {env: {...process.env, SITE: `http://127.0.0.1:${pg}/`, WAIT: "1500", ...env}}); let stdout = "", stderr = "";
  c.stdout.on("data", d => stdout += d); c.stderr.on("data", d => stderr += d); c.on("close", status => res({status, stdout, stderr})); });
let p = await run({});
check("一覧は index.html から読む・黙る中継と壊れた置き場は × と書く", /× 足りません/.test(p.stdout) && /中継 1\/2/.test(p.stdout) && /置き場 1\/2/.test(p.stdout) && /時間切れ/.test(p.stdout) && /503/.test(p.stdout), p.stdout + p.stderr);
check("2つ未満しか答えないと失敗（知らせが届く）", p.status === 1, p.status);
p = await run({RELAYS: `ws://127.0.0.1:${r1},ws://127.0.0.1:${r2}`, STORES: `http://127.0.0.1:${st},http://127.0.0.1:${st}`});
check("中継・置き場が2つずつ答え、ページもあれば成功", p.status === 0 && /○ 動いています/.test(p.stdout), p.stdout + p.stderr);
p = await run({RELAYS: `ws://127.0.0.1:${r1},ws://127.0.0.1:${r2}`, STORES: `http://127.0.0.1:${st},http://127.0.0.1:${st}`, SITE: `http://127.0.0.1:${sb}/`});
check("ページが開けないと失敗", p.status === 1 && /ページ ×/.test(p.stdout), p.stdout);
console.log(log.join("\n")); console.log(process.exitCode ? "NG あり" : "すべて OK"); process.exit(process.exitCode || 0);
