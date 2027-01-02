// recapp（テスト版）を、まねの中継・まねの置き場・まねの部屋（スピーカーの遅れ・部屋の響き・マイクの遅れ）で、はじめから確かめる
// できることは ● だけ：新しいテープ → 共有リンク → はじめから ●（いっしょに）→ 最後のあとで ●（続き）→ 途中で ● → 声を止めて ● → 深い重なり
// 使い方: node tests/recapp.e2e.js。本物の中継・置き場には何も送らない
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const {chromium} = require("playwright");
const ROOT = path.resolve(__dirname, "..");
let bad = 0; const check = (l, c, x) => { if (!c) bad++; console.log((c ? "OK  " : "NG  ") + l + (x != null && x !== "" ? "（" + x + "）" : "")); };
const pick = async (p, a) => { if (!(await p.isVisible(`#menu [data-act="${a}"]`))) await p.click('#sheet .bar [data-act="dots"]'); await p.click(`#menu [data-act="${a}"]`); };   // ･･･ の中から選ぶ
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch (e) {} await sleep(100); } return false; }
// 試しの音：和音とハイハット（いろいろな高さを含む、ふつうの曲に近い音）
const Sig = require("../sig.js");
const LIVEAPP = process.env.APP === "live";   // 運用版（index.html）を試すとき：APP=live（目印は recapp）
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
function wav(sec, f0) { const sr = 48000, n = sr * sec, b = Buffer.alloc(44 + n * 2); b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  const notes = [0, 3, 7, 5, 8, 2, 10, 4].map(k => f0 * 2 ** (k / 12));
  for (let i = 0; i < n; i++) { const t = i / sr, j = Math.floor(t * 2) % notes.length, f = notes[j]; let v = 0; for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * f * h * t) / h + Math.sin(2 * Math.PI * f * 1.5 * h * t) / (2 * h); v *= .12; const ph = (t * 4) % 1; if (ph < .04) v += (rnd() * 2 - 1) * .25 * (1 - ph / .04); b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + i * 2); }
  return b; }
fs.writeFileSync("/tmp/hk_base.wav", wav(8, 196));
// 取り込む試しのファイル：左右でちがう音の WAV（5秒）・音つきの動画（WebM 4秒）・音でないファイル
require("child_process").execSync("ffmpeg -loglevel error -y -f lavfi -i 'sine=f=330:d=5' -f lavfi -i 'sine=f=550:d=5' -filter_complex '[0][1]amerge=inputs=2' -ar 44100 /tmp/rc_in.wav && ffmpeg -loglevel error -y -f lavfi -i testsrc=d=4:s=160x120:r=10 -f lavfi -i 'sine=f=440:d=4' -ac 2 -c:v libvpx-vp9 -c:a libopus -shortest /tmp/rc_in.webm");
fs.writeFileSync("/tmp/rc_in.txt", "これは音ではありません");
const FAIL = {on: false, after: 0}, SLOW = {blob: 0, wk: 0};   // SLOW：置き場・受け口の読み込みを遅くする（遅い回線のまね）
const BL = /^https:\/\/(blossom\.primal\.net|blossom\.nostr\.build|blossom\.band|nostr\.download|cdn\.nostrcheck\.me)\//;   // まねの置き場
const store = [], blobs = new Map(), gets = new Map(), swap = new Set(); let uploads = [], realSockets = 0; const puts = [], badAuth = [];
const CORS = {"access-control-allow-origin": "*", "access-control-allow-methods": "PUT,GET,HEAD", "access-control-allow-headers": "*"};
async function blossom(route) {
  const q = route.request(), u = new URL(q.url()), h = q.headers();
  if (q.method() === "OPTIONS") return route.fulfill({status: 204, headers: CORS});
  if (q.method() === "GET" && SLOW.blob) await new Promise(z => setTimeout(z, SLOW.blob));
  if (q.method() === "PUT" && u.pathname === "/upload") {   // 置く許可を確かめる（本物の置き場と同じく：署名・kind 24242・この置き場あての server・指紋）
    let ev = null; try { ev = JSON.parse(Buffer.from(String(h.authorization || "").replace(/^Nostr /, ""), "base64").toString()); } catch (e) {}
    const tg = k => (ev && ev.tags || []).filter(t => t[0] === k).map(t => t[1]), body = q.postDataBuffer(), x = crypto.createHash("sha256").update(body).digest("hex");
    if (!ev || ev.kind !== 24242 || !tg("server").includes(u.host) || !tg("x").includes(x) || !tg("t").includes("upload")) { badAuth.push(u.host); return route.fulfill({status: 401, headers: {...CORS, "x-reason": "許可がない"}, body: ""}); }
  }
  if (q.method() === "DELETE" && FAIL.noDel) return route.fulfill({status: 403, headers: CORS, body: ""});   // 消すのを断る置き場
  if (q.method() === "DELETE") {   // 消す（BUD-02）：置いた本人の署名・kind 24242・t delete・この置き場あて・指紋
    let ev = null; try { ev = JSON.parse(Buffer.from(String(h.authorization || "").replace(/^Nostr /, ""), "base64").toString()); } catch (e) {}
    const tg = k => (ev && ev.tags || []).filter(t => t[0] === k).map(t => t[1]), x = u.pathname.slice(1, 65);
    if (!ev || ev.kind !== 24242 || !tg("server").includes(u.host) || !tg("x").includes(x) || !tg("t").includes("delete")) { badDel.push(u.host); return route.fulfill({status: 401, headers: CORS, body: ""}); }
    dels.push(u.host + "/" + x); blobs.delete(x); return route.fulfill({status: 200, headers: CORS, body: ""});
  }
  if (q.method() === "PUT" && u.pathname === "/upload" && FAIL.on && FAIL.after-- <= 0) return route.fulfill({status: 500, headers: {...CORS, "x-reason": "まねの故障"}, body: ""});
  if (q.method() === "PUT" && u.pathname === "/upload") { const body = q.postDataBuffer(), x = crypto.createHash("sha256").update(body).digest("hex"); if (!blobs.has(x)) uploads.push({x, n: body.length, type: h["content-type"]}); blobs.set(x, {body, type: h["content-type"]}); puts.push(u.host); return route.fulfill({status: 200, contentType: "application/json", headers: CORS, body: JSON.stringify({url: `${u.origin}/${x}`, sha256: x})}); }
  if (q.method() === "PUT") return route.fulfill({status: 200, contentType: "application/json", headers: CORS, body: "{}"});
  const x = u.pathname.slice(1, 65), b = blobs.get(x); gets.set(x, (gets.get(x) || 0) + 1);
  if (!b) return route.fulfill({status: 404, headers: CORS, body: ""});
  return route.fulfill({status: 200, headers: {...CORS, "content-type": b.type || "application/octet-stream"}, body: swap.has(x) ? Buffer.from("すりかえ") : b.body});
}
const subs = new Set(), dels = [], badDel = [], RELAY = {noDel: false, reqs: []};
function relay(ws) {
  if (!/^wss:\/\/(relay\.damus\.io|nos\.lol|relay\.primal\.net)\/?$/.test(ws.url())) realSockets++;
  ws.onMessage(m => { const d = JSON.parse(m);
    if (d[0] === "REQ") { const f = d[2] || {}; RELAY.reqs.push({ws, id: d[1], f, at: Date.now()});   // 本物の中継と同じく ids・since・until・limit にしたがう（新しい順に limit まで）
      const ok = e => (!f.ids || f.ids.includes(e.id)) && (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)) && (!f.since || e.created_at >= f.since) && (!f.until || e.created_at <= f.until) && Object.keys(f).filter(k => /^#[a-z]$/.test(k)).every(k => (e.tags || []).some(t => t[0] === k[1] && f[k].includes(t[1])));
      const live = e => (!f.ids || f.ids.includes(e.id)) && (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)) && Object.keys(f).filter(k => /^#[a-z]$/.test(k)).every(k => (e.tags || []).some(t => t[0] === k[1] && f[k].includes(t[1])));
      for (const s0 of [...subs]) if (s0.ws === ws && s0.id === d[1]) subs.delete(s0);
      const hit = store.filter(ok).sort((x, y) => y.created_at - x.created_at).slice(0, Number.isInteger(f.limit) ? f.limit : 1e9);
      const go = () => { for (const e of hit) ws.send(JSON.stringify(["EVENT", d[1], e])); ws.send(JSON.stringify(["EOSE", d[1]])); subs.add({ws, id: d[1], ok: live}); };
      const lag = RELAY.lag && RELAY.lag[d[1]]; if (lag) setTimeout(() => { try { go(); } catch (x) {} }, lag); else go(); }   // lag：この問い合わせだけ遅れて返す（遅い中継のまね）
    if (d[0] === "EVENT" && d[1].kind >= 30000 && d[1].kind < 40000) { const e = d[1], dt = ((e.tags || []).find(t => t[0] === "d") || [])[1]; const i = store.findIndex(x => x.kind === e.kind && x.pubkey === e.pubkey && ((x.tags || []).find(t => t[0] === "d") || [])[1] === dt); if (i >= 0) { if (store[i].created_at > e.created_at) { ws.send(JSON.stringify(["OK", e.id, false, "duplicate: older"])); return; } store.splice(i, 1); } }   // 差しかえ式（NIP-01）：同じ人・同じ種類・同じ d は、新しいものだけ
    if (d[0] === "EVENT" && d[1].kind === 5 && !RELAY.noDel) { const e = d[1], ids = (e.tags || []).filter(t => t[0] === "e").map(t => t[1]); for (let i = store.length - 1; i >= 0; i--) if (ids.includes(store[i].id) && store[i].pubkey === e.pubkey) store.splice(i, 1); }   // 中継も、本人の頼みなら消す（NIP-09）
    if (d[0] === "EVENT") { const e = d[1]; if (!store.some(x => x.id === e.id)) { store.push(e); for (const s of subs) if (s.ok(e)) try { s.ws.send(JSON.stringify(["EVENT", s.id, e])); } catch (x) {} } ws.send(JSON.stringify(["OK", e.id, true, ""])); } });
}
// パスキーのまね（キーチェーンは試験の外に置き、ブラウザをまたいで同じものが出る）
const KC = {};
const PKM = () => {
  const u8 = a => new Uint8Array(a), prfOf = id => { const o = new Uint8Array(32); for (let i = 0; i < 32; i++) o[i] = (id[i % id.length] * 7 + i) & 255; return o.buffer; };
  const mk = c => ({rawId: u8(c.id).buffer, id: "x", type: "public-key", response: {userHandle: u8(c.user).buffer}, getClientExtensionResults: () => ({prf: {results: {first: prfOf(c.id)}}})});
  window.PublicKeyCredential = window.PublicKeyCredential || function () {};
  Object.defineProperty(navigator, "credentials", {value: {
    create: async o => { const c = {id: [...crypto.getRandomValues(new Uint8Array(16))], user: [...new Uint8Array(o.publicKey.user.id)]}; await window.__kcSave(c); return {...mk(c), getClientExtensionResults: () => ({prf: {enabled: true, results: {first: prfOf(c.id)}}})}; },
    get: async o => { const c = await window.__kcGet(); if (!c) throw Object.assign(new Error("なし"), {name: "NotAllowedError"}); return mk(c); }}});
};
// まねの部屋：流した音（スピーカーの遅れ → 部屋の響き → 小さく）と、弾く人の音（聞こえた時刻に合わせて弾く）が、マイクの遅れのあとで入る
const SIM = () => {
  window.__T = 1;
  const C0 = AudioNode.prototype.connect, S0 = AudioBufferSourceNode.prototype.start;
  AudioNode.prototype.connect = function (d, ...a) { const r = C0.call(this, d, ...a); if (d instanceof AudioDestinationNode && this.context.__tap) C0.call(this, this.context.__tap); return r; };
  AudioBufferSourceNode.prototype.start = function (w, ...a) { const c = this.context; if (c.__perf) { const f = c.__perf; c.__perf = null; f(w || c.currentTime); } return S0.call(this, w, ...a); };
  let s = 11; const r = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296 * 2 - 1;   // 32bit の整数で（小数で計算すると、同じ並びがくり返し、別の人の音がそっくりになる）
  navigator.mediaDevices.getUserMedia = async () => {
    if (window.__simCfg.gumMs) await new Promise(z => setTimeout(z, window.__simCfg.gumMs));   // マイクを開くのに時間がかかる端末のまね
    const c = window.__recapp.ac(), k = window.__simCfg, sr = c.sampleRate;
    const tap = c.__tap = c.createGain(), spk = c.createDelay(1), room = c.createConvolver(), bg = c.createGain(), mix = c.createGain(), mic = c.createDelay(1), out = c.createMediaStreamDestination();
    spk.delayTime.value = k.spk; mic.delayTime.value = k.mic; bg.gain.value = k.bleed; room.normalize = false;
    const ir = c.createBuffer(1, Math.round(.15 * sr), sr), d = ir.getChannelData(0); d[0] = 1; d[Math.round(.003 * sr)] = .5; d[Math.round(.007 * sr)] = -.3; d[Math.round(.012 * sr)] = .25; for (let i = Math.round(.015 * sr); i < d.length; i++) d[i] += r() * .05 * Math.exp(-i / (.04 * sr)); room.buffer = ir;
    const wm = c.createGain(); if (k.warm) { wm.gain.setValueAtTime(0, c.currentTime); wm.gain.setValueAtTime(1, c.currentTime + k.warm); }   // warm：iPhone のように、開いてしばらくマイクから 0 しか来ない
    C0.call(tap, spk); C0.call(spk, room); C0.call(room, bg); C0.call(bg, mix); C0.call(mix, mic); C0.call(mic, wm); C0.call(wm, out);
    const nz = c.createBuffer(1, sr, sr), nd = nz.getChannelData(0); for (let i = 0; i < sr; i++) nd[i] = r() * .002; const ns = c.createBufferSource(); ns.buffer = nz; ns.loop = true; C0.call(ns, mix); S0.call(ns);
    c.__perf = w => { const pb = c.createBuffer(1, Math.round(6 * sr), sr), pd = pb.getChannelData(0); for (const t of [.25, .75, 1.25, 1.75, 3.25, 3.75, 4.25, 4.75]) for (let i = 0; i < .03 * sr; i++) pd[Math.round(t * sr) + i] = r() * .5; const p = c.createBufferSource(); p.buffer = pb; C0.call(p, mix); S0.call(p, w + k.spk + (k.late || 0)); };
    if (k.tone) { const o = c.createOscillator(), g = c.createGain(); o.frequency.setValueAtTime(300, c.currentTime); o.frequency.exponentialRampToValueAtTime(2400, c.currentTime + 30); g.gain.value = k.tone; C0.call(o, g); C0.call(g, mix); o.start(); }   // 弾く人のかわりに、まっすぐな音（つなぎ目の乱れが分かるように）
    if (k.solo) c.__perf(c.currentTime + .3);
    return out.stream;
  };
};
// 録った音の中で、弾く人の最初の音がどこにあるか（秒）と、ある区間の大きさ（dB）
const MEAS = () => { window.__onset = (x, sr, from = .15) => { for (let i = Math.round(from * sr); i < x.length; i++) if (Math.abs(x[i]) > .2) return i / sr; return -1; };
  window.__db = (x, sr, a, b) => { let e = 0; for (let i = Math.round(a * sr); i < Math.round(b * sr); i++) e += x[i] * x[i]; return 10 * Math.log10(e / ((b - a) * sr) + 1e-20); }; };
(async () => {
  const srv = http.createServer(async (q, r) => { if (SLOW.wk && /rec\.worklet\.js/.test(q.url)) await new Promise(z => setTimeout(z, SLOW.wk)); const f = path.join(ROOT, q.url.split("?")[0].replace(/\/$/, "/index.html")); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, {"content-type": /\.m?js$/.test(f) ? "text/javascript" : "text/html; charset=utf-8"}); r.end(fs.readFileSync(f)); }).listen(0);
  const U = "http://127.0.0.1:" + srv.address().port + (LIVEAPP ? "/" : "/test/");
  const MISS = new Set();
  const b = await chromium.launch({args: ["--autoplay-policy=no-user-gesture-required"]}), errs = [], outside = [];
  async function dev(name, first, hash = "", init) {
    const c = await b.newContext({viewport: {width: 390, height: 820}, acceptDownloads: true, locale: "ja-JP"});
    if (process.env.I18N_AUDIT) await c.addInitScript(() => { window.__LANG = "en"; window.__I18N_DRY = true; }); await c.grantPermissions(["clipboard-read", "clipboard-write"]);
    await c.routeWebSocket(/.*/, relay); await c.route(BL, blossom);
    await c.route(/^https?:\/\/(?!127\.0\.0\.1|blossom\.|nostr\.download|cdn\.nostrcheck\.me)/, r => { outside.push(name + " " + r.request().url()); r.fulfill({status: 404, body: ""}); });
    await c.exposeFunction("__kcSave", x => { KC.c = x; }); await c.exposeFunction("__kcGet", () => KC.c || null); await c.addInitScript(PKM);
    await c.addInitScript(SIM); await c.addInitScript(MEAS); if (init) await c.addInitScript(init); if (!first) await c.addInitScript(() => { try { localStorage.setItem("recapp-test.seen", "1"); } catch (e) {} });
    const p = await c.newPage(); p.on("pageerror", e => errs.push(name + ": " + e.message)); p.on("console", m => { const x = m.text(); if (x.startsWith("I18NMISS ")) MISS.add(x.slice(9)); }); await p.goto(U + hash); await p.waitForFunction(() => window.__recapp && window.__recapp.net.up === 3); return p;
  }
  const H = (p, f, a) => p.evaluate(f, a);
  const row = async (p, id) => { while (await p.isVisible("#sheet")) await p.click('[data-act="close"]'); await H(p, () => window.__recapp.draw()); await p.click(`#list [data-open="${id}"]`); await p.waitForSelector("#sheet:not([hidden])"); };
  const newest = p => H(p, () => [...window.__recapp.items.values()].sort((a, b) => b.at - a.at || 0).map(i => i.id));
  const its = p => H(p, () => [...window.__recapp.items.values()].map(i => ({id: i.id, on: i.on, o: i.snd.o, d: i.snd.d, off: i.off, flat: !!i.flat, pk: i.pk})));
  const WORDS = /重ね|書き出|トラック|ミキサー|返信|つなげ|まとめ/;
  const words = p => H(p, () => document.body.innerText + [...document.querySelectorAll("[aria-label]")].map(e => e.getAttribute("aria-label")).join(""));
  const view = p => H(p, () => document.getElementById("sheet").dataset.view);
  const recFor = async (p, ms) => { await p.click('[data-act="rec"]'); await until(() => H(p, () => !!document.getElementById("mtr"))); await sleep(ms); await p.click('[data-act="recstop"]'); await until(() => H(p, () => !!document.querySelector('[data-act="post"]')), 30000); };
  const send = async p => { const n = await H(p, () => window.__recapp.items.size); await p.click('[data-act="post"]'); await until(() => H(p, n => window.__recapp.items.size === n + 1 && !!document.querySelector('[data-act="rec"]'), n), 30000); return view(p); };
  const nameFlash = async () => {
  { // 名前を変えたテープ：はじめて開く端末でも、開きなおしても、古い名前が一瞬も出ない（名前の記録が遅れて届いても）
    const Y1 = await dev("Y1", false); await H(Y1, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1}); await Y1.click('[data-act="new"]'); await recFor(Y1, 900); await Y1.fill("#dw", "旧い名前"); const y = await send(Y1);
    await Y1.click('#sheet .bar [data-act="dots"]'); await Y1.click('#menu [data-act="rename"]'); await Y1.fill("#rn", "新しい名前"); await Y1.click('#menu [data-act="rnok"]');
    await until(() => store.some(e => e.kind === 4164 && JSON.parse(e.content).w === "新しい名前"));
    const watch = () => { window.__oldSeen = 0; new MutationObserver(() => { const l = document.getElementById("list"), s = document.getElementById("sheet"); if ((l && /旧い(名前|秘密)/.test(l.textContent)) || (s && !s.hidden && /旧い(名前|秘密)/.test(s.querySelector(".tt") ? s.querySelector(".tt").textContent : ""))) { window.__oldSeen++; (window.__oldTxt = window.__oldTxt || []).push(Math.round(performance.now()) + " " + (l ? l.textContent.slice(0, 60) : "") + " | " + (s && s.querySelector(".tt") ? s.querySelector(".tt").textContent : "")); } }).observe(document, {subtree: true, childList: true, characterData: true}); };
    RELAY.lag = {lnk: 900};
    const Y2 = await dev("Y2", false, "", watch); await until(() => H(Y2, id => window.__recapp.items.has(id), y), 15000); await sleep(1500);
    check("名前：はじめて開く端末で、名前の記録が遅れて届いても、古い名前が一瞬も出ない", await H(Y2, () => window.__oldSeen) === 0 && /新しい名前/.test(await H(Y2, () => document.getElementById("list").textContent)));
    await Y1.context().addInitScript(watch); await Y1.reload(); await Y1.waitForFunction(() => window.__recapp && window.__recapp.net.up === 3); await sleep(1500);
    check("名前：開きなおしても、古い名前が一瞬も出ない", await H(Y1, () => window.__oldSeen) === 0 && /新しい名前/.test(await H(Y1, () => document.getElementById("list").textContent)));
    RELAY.lag = null;
    // 非公開のテープ：テープと名前の記録は同じ鍵。鍵の束より先に届いても、どちらも待って開く（前は、あとのものが先のものを消していた）
    while (await Y1.isVisible("#sheet")) await Y1.click('[data-act="close"]');
    await H(Y1, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1}); await Y1.click('[data-act="new"]'); await recFor(Y1, 900); await Y1.click('#tp [data-act="scope"][data-v="priv"]'); await Y1.fill("#dw", "旧い秘密"); const yp = await send(Y1);
    await Y1.click('#sheet .bar [data-act="dots"]'); await Y1.click('#menu [data-act="rename"]'); await Y1.fill("#rn", "新しい秘密"); await Y1.click('#menu [data-act="rnok"]');
    await Y1.evaluate(() => { window.__sh = ""; navigator.share = async o => { window.__sh = o.url; }; }); await Y1.click('[data-act="share"]'); await Y1.click('#shp [data-act="shlink"]'); const ylink = await H(Y1, () => window.__sh);
    await until(() => store.filter(e => e.kind === 4164).length >= 2); await sleep(500);
    const Y3 = await dev("Y3", false, "#" + ylink.split("#")[1], watch);
    check("名前：非公開のテープをリンクで初めて開いても、古い名前が一瞬も出ない", await until(() => H(Y3, v => window.__recapp.items.has(v) && window.__recapp.titleOf(window.__recapp.items.get(v)) === "新しい秘密", yp), 15000) && await H(Y3, () => window.__oldSeen) === 0, JSON.stringify(await H(Y3, () => window.__oldTxt)));
    { // 届く順がいちばん悪いとき（名前の記録 → テープ → 鍵の束）でも、テープが開いたときにはもう新しい名前
      RELAY.lag = {rm: 60000}; const Y4 = await dev("Y4", false, "#" + ylink.split("#")[1], watch); RELAY.lag = null;
      const zt = e => (e.tags || []).some(t => t[0] === "z"), kn = store.filter(e => e.kind === 4164 && zt(e)).sort((a, b) => b.created_at - a.created_at)[0], km = store.find(e => e.id === yp), kk = store.filter(e => e.kind === 34163 && zt(e)).sort((a, b) => b.created_at - a.created_at);
      for (const e of [kn, km, ...kk]) await H(Y4, e => window.__take(e), e); await sleep(1500);
      check("名前：非公開のテープと名前の記録が、鍵の束より先に届いても、新しい名前で開く（一瞬も古い名前が出ない）", await H(Y4, v => window.__recapp.items.has(v) && window.__recapp.titleOf(window.__recapp.items.get(v)) === "新しい秘密", yp) && await H(Y4, () => window.__oldSeen) === 0, JSON.stringify(await H(Y4, v => [window.__recapp.items.has(v), window.__recapp.items.has(v) && window.__recapp.titleOf(window.__recapp.items.get(v)), window.__oldTxt], yp)));
    }
    let bad = 0; for (let k = 0; k < 4; k++) { await Y1.reload(); await Y1.waitForFunction(() => window.__recapp && window.__recapp.net.up === 3); await sleep(1200); bad += await H(Y1, v => window.__oldSeen + (window.__recapp.titleOf(window.__recapp.items.get(v)) === "新しい秘密" ? 0 : 1), yp); }
    check("名前：非公開のテープも、何度開きなおしても古い名前が一瞬も出ない", bad === 0, String(bad));
    await row(Y1, y); check("名前：はじめの声の名札も、新しい名前", await H(Y1, () => /新しい名前/.test(document.getElementById("lanes").textContent) && !/旧い名前/.test(document.getElementById("lanes").textContent)));
  }
  };
  const warmRec = async () => {   // 録りはじめ：マイクが生きるまで「準備中」。「録っています」が出たとたんに話しても、はじめから録れる
    const K = await dev("K1", false); await H(K, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, warm: .9}); await K.click('[data-act="new"]'); await K.click('[data-act="rec"]');
    check("録りはじめ：マイクがまだ無音のあいだは「準備中」（録っています、は出ない）", await until(() => H(K, () => !!document.querySelector('#tp [aria-label="マイクの準備をしています"]') && /マイクの準備/.test(document.getElementById("hint").textContent) && !document.getElementById("mtr")), 3000));
    await until(() => H(K, () => !!document.getElementById("mtr")), 5000); await H(K, () => { const c = window.__recapp.ac(); c.__perf(c.currentTime); });   // 「録っています」が出たとたんに、話しはじめる
    await sleep(2200); await K.click('[data-act="recstop"]'); await until(() => H(K, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    const on = await H(K, () => window.__onset(window.__lastTake.raw, window.__lastTake.sr, 0));
    check("録りはじめ：「録っています」が出てすぐの最初の音から録れている（消えない）", on > .2 && on < .6, String(on));
    await K.click('#tp [data-act="retake"]');
    await K.click('[data-act="rec"]'); await until(() => H(K, () => !!document.querySelector('#tp [aria-label="マイクの準備をしています"]') || !!document.getElementById("mtr")), 3000);
    if (await H(K, () => !document.getElementById("mtr"))) { await K.click('#tp [data-act="recstop"]'); check("録りはじめ：準備中に「やめる」と、何も残らずもとにもどる", await until(() => H(K, () => !!document.querySelector('#tp [data-act="rec"]') && !document.querySelector('#tp [data-act="post"]')), 3000)); }
    else check("録りはじめ：2回目はマイクがすぐ生きる", true);
  };
  const recSpeed = async () => {   // 押してから「録っています」までの時間。遅い端末・遅い回線のまね（マイクを開くのに 0.5秒・受け口の読み込み 0.3秒・置き場 0.6秒）
    const meas = p => H(p, () => new Promise(z => { const t = performance.now(); const mo = new MutationObserver(() => { if (document.getElementById("mtr")) { mo.disconnect(); z(Math.round(performance.now() - t)); } }); mo.observe(document.body, {subtree: true, childList: true}); document.querySelector('#tp [data-act="rec"]').click(); setTimeout(() => z(-1), 8000); }));
    const cfg = () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, gumMs: 500};
    SLOW.wk = 300; const S1 = await dev("S1", false); await H(S1, cfg); await S1.click('[data-act="new"]');
    const a = await meas(S1); await sleep(1500); await S1.click('[data-act="recstop"]'); await until(() => H(S1, () => !!document.querySelector('#tp [data-act="post"]')), 30000); const s1 = await send(S1);
    const S2 = await dev("S2", false); await until(() => H(S2, id => window.__recapp.items.has(id), s1)); await H(S2, cfg); await row(S2, s1); await H(S2, () => window.__recapp.setPH(0));
    SLOW.blob = 600; const bt = await meas(S2); SLOW.blob = 0; SLOW.wk = 0; await sleep(600); await S2.click('[data-act="recstop"]');
    console.log("TIME 新しいテープ " + a + "ms / ほかの人のテープに重ねる " + bt + "ms " + JSON.stringify(await H(S2, () => window.__recT || null)));
    check("録りはじめ：遅い端末・回線でも、押してから「録っています」まで、新しいテープは 0.7秒以内・重ねるときも 1秒以内（待ちを重ねず、いっしょに進める）", a >= 0 && a < 700 && bt >= 0 && bt < 1000, a + " / " + bt);
  };
  if (process.env.ONLY === "speed") { await recSpeed(); await b.close(); srv.close(); console.log(bad ? `NG ${bad} 件` : "すべて OK"); process.exit(bad ? 1 : 0); }
  if (process.env.ONLY === "warm") { await warmRec(); await b.close(); srv.close(); console.log(bad ? `NG ${bad} 件` : "すべて OK"); process.exit(bad ? 1 : 0); }
  if (process.env.ONLY === "name") { await nameFlash(); await b.close(); srv.close(); console.log(bad ? `NG ${bad} 件` : "すべて OK"); process.exit(bad ? 1 : 0); }
  const A = await dev("A", true); const A_SK = await H(A, () => JSON.parse(localStorage.getItem("recapp-test.sk")));
  check("はじめて開くと注意が出る（18歳未満・権利・消せない・公開をやめることがある）", /18歳未満/.test(await A.textContent("#sheet")) && /残ることがあります/.test(await A.textContent("#sheet")) && /公開をやめることがあります/.test(await A.textContent("#sheet")));
  check("ご案内は、使い方を「聞く・録る・送る」の順に書く（途中なら いっしょに・最後のあとなら 続き・長押し）・だれが聞けるか・気をつけること", await H(A, () => { const t = document.getElementById("sheet").textContent; return /聞く.*録る.*送る/s.test(t) && /公開.*非公開.*自分だけ/s.test(t) && /いっしょに/.test(t) && /続き/.test(t) && /長押し/.test(t); }));
  await A.click('[data-act="first"]');
  await A.click('[data-act="me"]');
  check("右上の「名前」で、あなたの画面（写真をえらぶ・名前・公開され残ること・分かる写真は乗せない）", await H(A, () => { const t = document.getElementById("sheet").textContent; return /公開され、あとで変えても前のものが残ります/.test(t) && /分かる写真は使わないで/.test(t) && !!document.getElementById("pf") && /本名でなくてよい/.test(document.getElementById("mn").placeholder) && !document.querySelector("[data-act=hue]"); }));
  const up0 = uploads.length; await A.setInputFiles("#pf", "/tmp/face.jpg");
  check("写真をえらぶと、正方形に切ったアイコンがその場に出る", await until(() => H(A, () => !!document.querySelector("#picv img"))));
  await A.fill("#mn", "あお\u202e<b>x</b>ずっと長い名前をつけてみるとどうなるかな"); await A.click('[data-act="saveme"]');
  await until(() => uploads.length > up0);
  { const u = uploads[uploads.length - 1], body = blobs.get(u.x).body; check("アイコンは 256px の webp・80KB 以下に描きなおして置く（撮った機械・場所などの情報は消える）", u.type === "image/webp" && body.length <= 80000 && body.indexOf("SecretCam") < 0 && body.indexOf("Exif") < 0 && body.readUInt32LE(4) > 0, u.type + " " + body.length); }
  check("名前は20字まで・見えない文字はのぞく。右上に自分のアイコンと名前。色は写真から（赤い写真なら赤）", await until(() => H(A, () => { const w = window.__recapp.who(window.__recapp.ME); return w && w.n.length <= 20 && w.n.startsWith("あお<b>x</b>ずっと") && !/\u202e/.test(w.n) && w.c != null && (w.c < 30 || w.c > 330) && !!w.i && !!document.querySelector("#me img"); })), JSON.stringify(await H(A, () => [window.__recapp.who(window.__recapp.ME), document.getElementById("me").textContent])));
  await A.click('[data-act="close"]');
  check("はじめての人には、真ん中に大きな ● だけ", await H(A, () => !!document.querySelector(".hello .fab") && document.querySelectorAll(".hello button").length === 1));
  // 1) 新しいテープ：その場で録って送る
  await H(A, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1});
  await A.click('.hello [data-act="new"]');
  check("新しいテープの画面は、▶ と ● だけ（ファイルは ⤴ の中。文の欄・♡・つなげるなどはない）", await H(A, () => [...document.querySelectorAll("#tp [data-act]")].map(b => b.dataset.act).join() === "play,rec" && !document.querySelector("textarea,input[type=text],[data-act=heart],[data-act=make],[data-act=dub]")));
  const hint = p => H(p, () => document.getElementById("hint").textContent);
  check("いま何をすればいいかが、ひと言で出る（● を押して話す…）", /を押して、話す/.test(await hint(A)));
  await A.click('[data-act="rec"]'); await until(() => H(A, () => !!document.getElementById("mtr")));
  check("録っているあいだは「終わったら ■」（■ は止めるボタンと同じ絵）", await until(() => H(A, () => { const h = document.getElementById("hint"), i = [...h.querySelectorAll(".ic svg")].map(x => x.innerHTML), b = document.querySelector('#tp [data-act="recstop"] svg'); return /終わったら/.test(h.textContent) && !!b && i.includes(b.innerHTML); }), 3000)); await sleep(2500); await A.click('[data-act="recstop"]'); await until(() => H(A, () => !!document.querySelector('[data-act="post"]')), 30000);
  check("録り終えると、緑の知らせ「✓ 録れました（長さ）。▶ で聞いてみて、よければ 送る」（▶ はボタンと同じ絵）", /✓ 録れました（0:0\d）.*よければ 送る/.test(await hint(A)) && await H(A, () => { const i = document.querySelector("#hint .ic svg"), b = document.querySelector('#tp [data-act="play"] svg'); return !!i && !!b && i.innerHTML === b.innerHTML && !/[▶✓]\s*送る/.test(document.getElementById("hint").textContent.replace(/^✓ 録れました/, "")); }) && await H(A, () => document.getElementById("hint").classList.contains("ok")));
  check("ボタンの下に、何をするかが書いてある（録りなおす・聞く・✓ 送る）", await H(A, () => [...document.querySelectorAll("#tp .bt small")].map(x => x.textContent).join() === "録りなおす,聞く,送る"));
  check("止めると ↺ ▶ ✓ と、新しいテープなら だれが聞けるか（公開・非公開・自分だけ。はじめは公開）だけ（流していないので、ずらさない）", await H(A, () => [...document.querySelectorAll("#tp [data-act]")].map(b => b.dataset.act).join() === "scope,scope,scope,retake,play,post" && document.querySelector('#tp [data-act="scope"].on').dataset.v === "pub" && window.__lastTake.how === "なし"));
  check("ひとりで録った音は、そのまま（雑音消し・切り落としをしない＝ぶつぎれにならない）", await H(A, () => { const T = window.__lastTake, d = window.__recapp.draft().snd.pcm; if (T.gate !== 0 || !T.raw || T.raw.length !== d.length) return false; for (let i = 0; i < d.length; i++) if (d[i] !== T.raw[i]) return false; return true; }), await H(A, () => JSON.stringify({g: window.__lastTake.gate})));
  const v1 = await send(A);
  check("聞く位置の赤い線は、動かすとついてくる", await H(A, () => { window.__recapp.setPH(0); const a = document.getElementById("head").style.left; window.__recapp.setPH(1); return parseFloat(a) === 0 && parseFloat(document.getElementById("head").style.left) > 10; }), await H(A, () => document.getElementById("head").style.left + " " + document.getElementById("lanes").dataset.d));
  check("送ると、緑の知らせ「✓ 送りました」", await until(() => H(A, () => /✓ 送りました/.test(document.getElementById("hint").textContent) && document.getElementById("hint").classList.contains("ok"))));
  check("送ると、そのテープが開く（声1本・0秒目から）。大きさは自動でそろう（-16 LUFS 前後・山 -1dB 以下）", await H(A, v => { const h = window.__recapp, it = h.items.get(v), P = window.__lastPack; return it && !it.on && h.audioOf(it).length === 1 && it.snd.o < 400 && Math.abs(P.L1 + 16) <= 1.5; }, v1) && uploads.some(u => u.type === "audio/webm"), JSON.stringify(await H(A, () => window.__lastPack)));
  // 1b) ▶ と ■ は、どんなときも、すぐ・確かに効く
  const pstate = () => H(A, () => ({b: [...document.querySelectorAll("#tp [data-act]")].map(b => b.dataset.act).join(), n: window.__recapp.playing(), p: window.__recapp.play(), t: document.getElementById("toast").textContent, ph: window.__recapp.ph()}));
  await H(A, () => window.__recapp.setPH(0)); await A.click('#tp [data-act="play"]');
  check("▶ を押すと、すぐ ■ にかわる（読み込み中も ■ で止められる）", (await pstate()).b.startsWith("stop"));
  await until(() => H(A, () => window.__recapp.play()));
  const ph1 = (await pstate()).ph; await sleep(600);
  check("鳴りはじめると、赤い線が進む", (await pstate()).ph > ph1 + .3, JSON.stringify(await pstate()));
  await A.click('#tp [data-act="stop"]');
  check("■ で、すぐ止まる（音も線も）", await H(A, () => !window.__recapp.play() && window.__recapp.playing() === 0 && !!document.querySelector('#tp [data-act="play"]')));
  await H(A, () => { window.__recapp.setPH(0); const b = () => document.querySelector("#tp [data-act=play],#tp [data-act=stop]"); b().click(); b().click(); });
  await sleep(1200);
  check("▶ をすぐ2回押すと、止まったまま（2重に鳴らない・あとから鳴りださない）", await H(A, () => !window.__recapp.play() && window.__recapp.playing() === 0 && !!document.querySelector('#tp [data-act="play"]')));
  await H(A, () => { const c = window.__recapp.ac(); c.suspend(); c.resume = () => new Promise(() => {}); });
  const tHang = Date.now(); await A.click('#tp [data-act="play"]');
  await until(() => H(A, () => !!document.querySelector('#tp [data-act="play"]') && /鳴らせません/.test(document.getElementById("toast").textContent)), 5000);
  check("音の出口が止まったままでも、待ちつづけない（2秒ほどで ▶ にもどり、知らせる）", Date.now() - tHang < 3500, String(Date.now() - tHang));
  const c0 = await A.evaluateHandle(() => window.__recapp.ac()); await A.click('#tp [data-act="play"]'); await until(() => H(A, () => window.__recapp.play()), 5000); await sleep(500);
  check("もう一度 ▶ で、音の出口を作りなおして鳴る（線も進む）", await A.evaluate(c => window.__recapp.ac() !== c && window.__recapp.ac().state === "running" && window.__recapp.ph() > .2, c0));
  await H(A, () => window.__recapp.ac().suspend()); const tFr = Date.now();
  await until(() => H(A, () => !window.__recapp.play() && !!document.querySelector('#tp [data-act="play"]')), 5000);
  check("鳴っている途中で時計が止まっても（電話・画面を消したなど）、2秒ほどで ▶ にもどり、知らせる", Date.now() - tFr < 3500 && /音が止まりました/.test((await pstate()).t), String(Date.now() - tFr));
  await A.click('#tp [data-act="play"]'); await until(() => H(A, () => window.__recapp.play()), 5000); const ph2 = (await pstate()).ph; await sleep(500);
  check("そのあと ▶ で、また鳴る", (await pstate()).ph > ph2 + .2);
  await A.click('#tp [data-act="stop"]');
  await A.click('[data-act="close"]');
  // 2) 曲のテープ（8秒）を、ほかの人が送っておく
  const sb = fs.readFileSync("/tmp/hk_base.wav"), sx = crypto.createHash("sha256").update(sb).digest("hex"); blobs.set(sx, {body: sb, type: "audio/wav"});
  const a1 = await H(A, async x => { const ev = await Sig.signEvent({kind: 4160, created_at: Math.floor(Date.now() / 1000) - 600, tags: [["t", "recapp-test"]], content: JSON.stringify({v: 6, w: "夏の曲", snd: {u: "https://blossom.primal.net/" + x, x, m: ["https://blossom.primal.net"], d: 8, o: 0, t: "audio/wav"}})}, Sig.newKey()); await window.__take(ev); window.__recapp.draw(); return ev; }, sx).then(ev => (store.push(ev), ev.id));
  await A.click(`#list [data-open="${a1}"]`); await A.click('[data-act="share"]'); await A.click('#shp [data-act="shlink"]'); const link = await A.evaluate(() => navigator.clipboard.readText());
  const sh1 = Buffer.from(a1.slice(0, 16), "hex").toString("base64url");
  check("⤴ 共有で、そのテープへの短いリンクが写る（印は11文字）", link.endsWith("#" + sh1) && link.split("#")[1].length === 11, link);
  await A.click('[data-act="close"]'); await H(A, h => location.hash = h, sh1);
  check("短いリンクで、そのテープが開く", await until(() => H(A, id => document.getElementById("sheet").dataset.view === id && location.hash === "#" + id, a1)));
  await A.click('[data-act="close"]');
  // 3) 別の人が共有リンクで開く
  const B = await dev("B", false, "#" + a1);
  check("前の長いリンクでも開き、声の横棒が1本", await until(() => H(B, id => document.getElementById("sheet").dataset.view === id && document.querySelectorAll("#lanes .ln").length === 1, a1)));
  const bb = await B.$('#tp [data-act="rec"]'); const bx = await bb.boundingBox(); await B.mouse.move(bx.x + 20, bx.y + 20); await B.mouse.down(); await sleep(700);
  check("● を長押しすると、短い説明が出る（途中なら いっしょに・最後のあとなら 続き）", /いっしょに.*続き/.test(await H(B, () => (document.querySelector(".tip") || {}).textContent || "")));
  await B.mouse.up(); await sleep(300);
  check("長押しのあとは、押したことにならない（録りはじめない）", await H(B, () => !document.getElementById("mtr")));
  check("テープを開くと「▶ で聞く。● で この位置から いっしょに」（▶ ● はボタンと同じ絵）", /で聞く。\s*を押すと、この位置からいっしょに/.test(await hint(B)) && await H(B, () => document.querySelectorAll("#hint .ic svg").length === 2));
  check("聞く位置を示すものは1つだけ（帯と赤い線がひとつながり）", await H(B, () => !document.querySelector("input[type=range]") && document.querySelectorAll(".head").length === 1));
  { const rb = await (await B.$("#ruler")).boundingBox(); await B.mouse.click(rb.x + rb.width * .5, rb.y + rb.height / 2); }
  check("上の帯をさわると、そこへ動く（8秒のテープの真ん中＝4秒）", Math.abs(await H(B, () => window.__recapp.ph()) - 4) < .2);
  await B.keyboard.press("ArrowRight");
  check("帯は ← → でも1秒ずつ動く", Math.abs(await H(B, () => window.__recapp.ph()) - 5) < .2);
  await H(B, () => window.__recapp.setPH(8.1));
  check("最後のあとにいると「● でこのあとに続き」", /このあとに続き/.test(await hint(B)));
  await H(B, () => window.__recapp.setPH(0));
  // 4) はじめから ●：曲を流しながら録る＝いっしょに（スピーカーで）
  await H(B, () => { window.__simCfg = {spk: .03, mic: .015, bleed: .4}; window.__lastPlay = null; });
  await B.click('[data-act="rec"]'); await until(() => H(B, () => !!window.__lastPlay)); await sleep(6000);
  check("録るあいだは、流す音を大きめに（約 9dB・割れないよう押さえて）。小さいときの案内（音量ボタン・イヤホン）も出る", await H(B, () => window.__lastPlay.mon === true && /音量ボタン/.test(document.getElementById("hint").textContent)));
  await B.click('[data-act="recstop"]');
  await until(() => H(B, () => !!document.querySelector('[data-act="post"]')), 30000);
  const r = await H(B, () => { const d = window.__recapp.draft().snd, T = window.__lastTake; return {how: T.how, on: __onset(d.pcm, d.sr), cut: __db(T.raw, d.sr, 2.0, 3.0) - __db(d.pcm, d.sr, 2.0, 3.0)}; });
  check("はじめから録ると、ずれを自動で合わせ（1ms 以内）、流れた曲を自動で差し引く（10dB 以上）", r.how === "聞こえた音" && Math.abs(r.on - .25) <= .001 && r.cut >= 10, JSON.stringify(r));
  check("録っている声は、赤い横棒で、いまの位置から出る", await H(B, () => !!document.querySelector("#lanes .ln.me")));
  check("録り終えると、ひと言の欄が出る（なくてもよい）", await H(B, () => { const i = document.getElementById("dw"); return !!i && i.value === "" && /なくてもよい/.test(i.placeholder); }));
  await B.fill("#dw", "ハモってみた <img src=x onerror=window.__x=1>"); await B.click('#tp [data-act="play"]'); await sleep(300); await B.click('#tp [data-act="stop"]');
  check("聞きなおしても、書いたひと言は消えない", await H(B, () => /ハモってみた/.test(document.getElementById("dw").value)));
  const lb = await send(B);
  check("ひと言は、その声の横棒に出る（文字のまま。画面の部品にはならない）", await H(B, l => { const it = window.__recapp.items.get(l), ln = document.querySelector(`#lanes [data-id="${l}"]`); window.__recapp.draw(); return /^ハモってみた <img/.test(it.w) && ln.textContent === it.w && !ln.querySelector("img") && !window.__x; }, lb));
  check("送ると、元のテープ＋自分の声の、新しいテープが開く（声2本・0秒目から）", await H(B, ([l, a]) => { const h = window.__recapp, it = h.items.get(l); return it.on === a && it.snd.o < 300 && h.audioOf(it).length === 2 && document.querySelectorAll("#lanes .ln").length === 2; }, [lb, a1]));
  check("テープの名前＝はじめの声のひと言（あとの声のテープでも、上と一覧に出る）", await H(B, ([l, w]) => document.querySelector(".tt").textContent === w && (window.__recapp.draw(), document.querySelector(`#list [data-open="${l}"] .w1`).textContent === w), [lb, "夏の曲"]));
  check("人は名前の文字でなく、アイコンだけで出る（声の頭・テープの上）", await H(B, () => document.querySelectorAll('#lanes .av[data-act="who"]').length === 2 && document.querySelectorAll('#ppl [data-act="who"]').length === 2 && document.getElementById("ppl").textContent.replace(/[？\s]/g, "") === ""));
  await B.click(`#lanes .av[data-src="${a1}"]`);
  check("声の頭のアイコンを押すと、その人のプロフィール。この声が録られたテープがいちばん上", await H(B, a => !!document.querySelector(`.srcrow [data-open="${a}"]`) && /この人が録ったテープ/.test(document.getElementById("sheet").textContent), a1));
  await B.click(`.srcrow [data-open="${a1}"]`);
  check("そのテープを押すと、元のテープへ（元をたどる）", await H(B, a => document.getElementById("sheet").dataset.view === a, a1));
  await H(B, l => location.hash = l, lb); await until(() => H(B, l => document.getElementById("sheet").dataset.view === l, lb));
  await B.click(`#lanes .av[data-src="${lb}"]`); await B.click('[data-act="close"]');
  check("プロフィールの ← で、見ていたテープにもどる", await H(B, l => document.getElementById("sheet").dataset.view === l, lb));
  check("名前を決めていない人のアイコンは「？」、長押しの説明は「名なしのプロフィール」", await H(B, () => /^名なしのプロフィール/.test(document.querySelector("#ppl [data-act=who]").getAttribute("aria-label"))));
  check("一覧には、いちばん新しいテープだけ（元のテープは中に入っている）", await H(B, ([l, a]) => { window.__recapp.draw(); return !!document.querySelector(`#list [data-open="${l}"]`) && !document.querySelector(`#list [data-open="${a}"]`); }, [lb, a1]));
  check("↑ で元のテープにもどれ、元のテープには ↳ で新しいテープが出る", await (async () => { await B.click('[data-act="up"]'); return H(B, ([l, a]) => document.getElementById("sheet").dataset.view === a && !!document.querySelector(`.kids [data-open="${l}"]`), [lb, a1]); })());
  check("画面のどこにも、録音のことば・チャットのことば（重ねる・書き出す・トラック・ミキサー・返信・つなげる・まとめる）がない", !WORDS.test(await words(B)));
  await until(() => H(B, v => window.__recapp.items.has(v), v1)); await H(B, v => location.hash = v, v1); await until(() => H(B, v => document.getElementById("sheet").dataset.view === v, v1));
  check("声の頭のしるしは、その人のアイコンの写真（置き場から取り、指紋を確かめたもの）", await until(() => H(B, () => !!document.querySelector("#lanes .av img") && !!document.querySelector("#ppl img"))));
  check("声の横棒に名前の文字は出ない（アイコンの長押しで名前）", await H(B, () => !/あお/.test(document.getElementById("lanes").textContent) && /^あお/.test(document.querySelector("#ppl [data-act=who]").getAttribute("aria-label"))));
  await B.click('#ppl [data-act="who"]');
  check("アイコンを押すと、その人のプロフィール（大きなアイコン・名前・その人が録ったテープ）", await H(B, v => /この人が録ったテープ/.test(document.getElementById("sheet").textContent) && /あお/.test(document.querySelector(".tt").textContent) && !!document.querySelector(".tt img") && !!document.querySelector(`#sheet [data-open="${v}"]`) && !document.getElementById("mn"), v1));
  check("前の名前の記録で、新しい名前を上書きしない", await H(B, async () => { const k = Sig.newKey(), pk = Sig.hex(Sig.pubkey(Sig.unhex(k))), t = Math.floor(Date.now() / 1000), m = (n, at) => Sig.signEvent({kind: 14160, created_at: at, tags: [["t", "recapp-test"]], content: JSON.stringify({v: 6, n, c: 8})}, k); await window.__take(await m("新", t)); await window.__take(await m("旧", t - 100)); return window.__recapp.who(pk).n === "新"; }));
  await B.click('[data-act="close"]');
  // 5) 最後まで聞いてから ●：続き（ラジオのリレー）
  const C = await dev("C"); await until(() => H(C, l => window.__recapp.items.has(l), lb)); await H(C, l => location.hash = l, lb); await until(() => H(C, l => document.getElementById("sheet").dataset.view === l, lb));
  await H(C, () => window.__recapp.setPH(8.2)); await H(C, () => { window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1}; window.__lastPlay = null; });
  await recFor(C, 2500);
  check("最後のあとで録るときは、何も流さない（ずらさない）", await H(C, () => window.__lastTake.how === "なし" && !window.__lastPlay));
  const c1 = await send(C);
  check("送ると、テープの最後のあとに声が続く（8.2秒目から）", await H(C, c => { const h = window.__recapp, it = h.items.get(c); return Math.abs(it.snd.o - 8200) <= 400 && h.audioOf(it).length === 3; }, c1), JSON.stringify((await its(C)).find(i => i.id === c1)));
  await H(C, () => window.__lastPlay = null); await C.click('#tp [data-act="play"]');
  check("▶ で、曲・いっしょの声・続きの声が、順に鳴る", await until(() => H(C, () => window.__lastPlay && window.__lastPlay.n === 3 && Math.max(...window.__lastPlay.offs) >= 7800)));
  await C.click('#tp [data-act="stop"]');
  // 6) 途中で ●：その位置から流しながら録る
  await H(C, () => window.__recapp.setPH(4)); await H(C, () => { window.__simCfg = {spk: .03, mic: .015, bleed: .4}; window.__lastPlay = null; });
  await C.click('[data-act="rec"]'); await until(() => H(C, () => !!window.__lastPlay)); await sleep(3000); await C.click('[data-act="recstop"]');
  await until(() => H(C, () => !!document.querySelector('[data-act="post"]')), 30000);
  const m = await H(C, () => { const d = window.__recapp.draft().snd, T = window.__lastTake; return {how: T.how, z: T.z, L: T.L, on: __onset(d.pcm, d.sr), offs: window.__lastPlay.offs, n: window.__lastPlay.n}; });
  check("途中から録ると、その位置から流し（前の声は 4秒ぶん先へ）、ずれを合わせる（1ms 以内）", m.how === "聞こえた音" && Math.abs(m.on - .25) <= .001 && m.offs.some(o => o === -4000), JSON.stringify(m));
  const c2 = await send(C);
  check("送ると、4秒目から鳴る声になる", await H(C, c => Math.abs(window.__recapp.items.get(c).snd.o - 4000) <= 300, c2));
  // 7) 声を止めて ●：止めた声を外した、新しいテープ
  await H(C, a => location.hash = a, lb); await until(() => H(C, l => document.getElementById("sheet").dataset.view === l, lb));
  await C.click(`#lanes [data-act="vsel"][data-id="${lb}"]`);
  check("横棒を押すと、その声の調節が出る（止める・音量・響きの3つだけ）", await H(C, () => { const v = document.getElementById("vc"); return !v.hidden && !!v.querySelector('[data-act="vmute"]') && !!v.querySelector("#vg") && v.querySelectorAll('[data-act="vrv"]').length === 3 && v.querySelectorAll("button,input").length === 5; }));
  await C.click('#vc [data-act="vmute"]');
  check("止めるを押すと、その声が止まる（うすくなる）", await H(C, l => document.querySelector(`#lanes [data-id="${l}"]`).classList.contains("off"), lb));
  await H(C, () => { window.__simCfg = {spk: .02, mic: .01, bleed: .4}; window.__lastPlay = null; });
  await recFor(C, 3000);
  check("止めた声は、録るときに流さない", await H(C, () => window.__lastPlay && window.__lastPlay.n === 1));
  const c3 = await send(C);
  check("送ると、止めた声を外した新しいテープ（曲＋自分の声）", await H(C, ([c, l]) => { const h = window.__recapp, it = h.items.get(c); return it.off.includes(l) && h.audioOf(it).length === 2 && !h.audioOf(it).some(a => a.id === l); }, [c3, lb]));
  // 7b) ⛓ つなぐ：このテープのあとに、ほかのテープがつづく（テープの中身は変えず、別のテープとして結ぶ）
  await H(C, v => location.hash = v, c1); await until(() => H(C, v => document.getElementById("sheet").dataset.view === v, c1));
  check("⛓ つなぐは、いつも ▶ ● の横にある", await H(C, () => !!document.querySelector('#tp [data-act="join"]') && /つなぐ/.test(document.querySelector("#tp").textContent)));
  const n0 = await H(C, () => window.__recapp.items.size), l0 = await H(C, c => window.__recapp.audioOf(window.__recapp.items.get(c)).length, c1);
  await C.click('#tp [data-act="join"]');
  check("⛓ を押すと「このテープのあとにつづくテープ」が並ぶ（このテープと元のテープは出ない）", await H(C, ([c, l, a, v]) => /このテープのあとにつづくテープ/.test(document.getElementById("pick").textContent) && !!document.querySelector(`#pick [data-id="${v}"]`) && ![c, l, a].some(x => document.querySelector(`#pick [data-id="${x}"]`)), [c1, lb, a1, v1]));
  await C.click(`#pick [data-id="${v1}"]`);
  check("選ぶと、緑の知らせ「〇〇を、このテープのあとにつなぎます」と ↺ やめる・✓ つなぐ（テープの声はそのまま）", await H(C, l0 => [...document.querySelectorAll("#tp [data-act]")].map(b => b.dataset.act).join() === "retake,post" && /このテープのあとにつなぎます/.test(document.getElementById("hint").textContent) && document.querySelectorAll("#lanes .ln").length === l0, l0));
  await C.click('#tp [data-act="post"]');
  check("つなぐと「✓ つなぎました」。新しいテープは作らず、このテープの声も変わらない", await until(() => H(C, ([c, v, n, l]) => { const h = window.__recapp; return /つなぎました/.test(document.getElementById("hint").textContent) && h.nextOf(c).some(x => x.b === v) && h.items.size === n && h.audioOf(h.items.get(c)).length === l; }, [c1, v1, n0, l0])));
  check("テープの下に「つながっているテープ ― このあとにつづく」（押すとそのテープへ・つないだ人のアイコン）", await H(C, v => /このあとにつづく/.test(document.getElementById("links").textContent) && !!document.querySelector(`#links [data-open="${v}"]`) && !!document.querySelector("#links .lkby .fc"), v1));
  await C.click(`#links [data-open="${v1}"]`);
  check("つながった先のテープには「この前」として元のテープ（行き来できる）", await H(C, ([c, v]) => document.getElementById("sheet").dataset.view === v && /この前/.test(document.getElementById("links").textContent) && !!document.querySelector(`#links [data-open="${c}"]`), [c1, v1]));
  check("一覧でも、つながっているテープに鎖のしるし", await H(C, v => { window.__recapp.draw(); return !!document.querySelector(`#list [data-open="${v}"] .lch`); }, v1));
  check("同じテープどうし・自分自身へのつながりは入れない", await H(C, async c => { const k = Sig.newKey(), t = Math.floor(Date.now() / 1000), m = (a, b) => Sig.signEvent({kind: 4162, created_at: t, tags: [["t", "recapp-test"]], content: JSON.stringify({v: 6, a, b})}, k); return !(await window.__take(await m(c, c))); }, c1));
  // 7c) 残す：声を選んで（止めて）、録らずに新しいテープとして残す（書き出しにあたる）
  await H(C, l => location.hash = l, lb); await until(() => H(C, l => document.getElementById("sheet").dataset.view === l, lb));
  if (await H(C, l => window.__recapp.mutes(l).has(l), lb)) { await C.click(`#lanes [data-act="vsel"][data-id="${lb}"]`); await C.click('#vc [data-act="vmute"]'); await C.click(`#lanes [data-act="vsel"][data-id="${lb}"]`); }
  check("声を止めていないときは「残す」は出ない", await H(C, () => !document.querySelector('#tp [data-act="keep"]')));
  await C.click(`#lanes [data-act="vsel"][data-id="${a1}"]`); await C.click('#vc [data-act="vmute"]');
  check("声を止めると「残す」が出て、案内に「録らずに…残すなら 残す」", await H(C, () => !!document.querySelector('#tp [data-act="keep"]') && /残すなら/.test(document.getElementById("hint").textContent)));
  await C.click('#tp [data-act="keep"]');
  check("残すを押すと、緑の知らせ「止めた声（1つ）を外して…新しいテープとして残します」と ↺ ▶ ✓ 残す・ひと言の欄", await H(C, () => /止めた声（1つ）を外して/.test(document.getElementById("hint").textContent) && [...document.querySelectorAll("#tp [data-act]")].map(b => b.dataset.act).join() === "retake,play,post" && !!document.getElementById("dw")));
  await C.fill("#dw", "ベースだけ"); const upK = uploads.length;
  const kp = await send(C);
  check("✓ 残すで、止めた声を外した新しいテープ（録った声も置き場への送りもなし・音は元のまま）", await H(C, ([k, a, l]) => { const h = window.__recapp, it = h.items.get(k), ls = h.audioOf(it); return !it.snd && it.on === l && it.off.includes(a) && ls.length === 1 && ls[0].id === l && it.w === "ベースだけ" && /✓ 残しました/.test(document.getElementById("hint").textContent); }, [kp, a1, lb]) && uploads.length === upK);
  // 7d) 声ごとの音量・響き：聞きながら変えられ、残すとテープに書く（音は送りなおさない）
  await H(C, l => location.hash = l, lb); await until(() => H(C, l => document.getElementById("sheet").dataset.view === l, lb));
  if (await H(C, l => window.__recapp.mutes(l).has(l), lb)) { await C.click(`#lanes [data-act="vsel"][data-id="${lb}"]`); await C.click('#vc [data-act="vmute"]'); await C.click(`#lanes [data-act="vsel"][data-id="${lb}"]`); }
  await C.click(`#lanes [data-act="vsel"][data-id="${a1}"]`); if (await H(C, () => !!document.querySelector('#vc [data-act="vmute"].on'))) await C.click('#vc [data-act="vmute"]');
  await C.evaluate(() => { const r = document.getElementById("vg"); r.value = "60"; r.dispatchEvent(new Event("input", {bubbles: true})); });
  await C.click('#vc [data-act="vrv"][data-v="2"]');
  if (process.env.SHOT) await C.screenshot({path: process.env.SHOT});
  check("音量 60%・響き たっぷり にすると「残す」が出る", await H(C, () => document.getElementById("vgv").textContent === "60%" && !!document.querySelector('#vc [data-act="vrv"][data-v="2"].on') && !!document.querySelector('#tp [data-act="keep"]')));
  await H(C, () => window.__lastPlay = null); await C.click('#tp [data-act="play"]'); await until(() => H(C, () => !!window.__lastPlay));
  check("▶ で聞くと、その声だけ音量 0.6・響き たっぷり", await H(C, a => { const P = window.__lastPlay, i = P.xs.findIndex((x, k) => P.gains[k] === .6); return i >= 0 && P.rvs[i] === 2 && P.gains.filter(g => g === 1).length === P.n - 1; }, a1), await H(C, () => JSON.stringify(window.__lastPlay)));
  await C.click('#tp [data-act="keep"]'); const upM = uploads.length; const km = await send(C);
  check("残すと、音量・響きを書いたテープ（置き場への送りなし）。開くと同じ聞こえ方", await H(C, ([k, a]) => { const h = window.__recapp, it = h.items.get(k), v = h.audioOf(it).find(x => x.id === a); return !it.snd && it.mx[a] && it.mx[a][0] === .6 && it.mx[a][1] === 2 && v && v.g === .6 && v.rv === 2; }, [km, a1]) && uploads.length === upM);
  check("おかしな音量・響き（10倍・ちがう印）は、範囲に収めるか入れない", await H(C, async ([l, a]) => { const k = Sig.newKey(), ev = await Sig.signEvent({kind: 4160, created_at: Math.floor(Date.now() / 1000), tags: [["t", "recapp-test"], ["e", l]], content: JSON.stringify({v: 6, on: l, off: [], mx: {[a]: [10, 9], "<x>": [1, 1]}})}, k); await window.__take(ev); const it = window.__recapp.items.get(ev.id); return it && it.mx[a][0] === 2 && it.mx[a][1] === 2 && Object.keys(it.mx).length === 1; }, [lb, a1]));
  // 8) 深い重なり：前の声が8本あると、裏で1本にしてから録る
  const xs = []; for (let i = 0; i < 9; i++) { const body = wav(2, 150 + i * 20), x = crypto.createHash("sha256").update(body).digest("hex"); blobs.set(x, {body, type: "audio/wav"}); xs.push(x); }
  const deep = await H(A, async ({xs, a}) => { let on = a, at = window.__recapp.items.get(a).at; for (const x of xs) { const ev = await Sig.signEvent({kind: 4160, created_at: ++at, tags: [["t", "recapp-test"], ["e", on]], content: JSON.stringify({v: 6, on, snd: {u: "https://blossom.primal.net/" + x, x, m: ["https://blossom.primal.net"], d: 2, o: 0}})}, Sig.newKey()); await window.__take(ev); on = ev.id; } window.__recapp.draw(); return on; }, {xs, a: a1});
  await H(A, d => location.hash = d, deep); await until(() => H(A, d => document.getElementById("sheet").dataset.view === d, deep));
  await H(A, () => window.__simCfg = {spk: .02, mic: .01, bleed: .2}); await recFor(A, 2500);
  const k = await send(A);
  const fl = await H(A, k => { const h = window.__recapp, it = h.items.get(k); return {flat: !!it.flat, n: h.audioOf(it).length}; }, k);
  check("前の声が8本以上なら、裏で1本にしてから送る（聞くときは2本だけ取る）", fl.flat && fl.n === 2, JSON.stringify(fl));
  check("1本にした声は「それまでの声」と出て、しるしを押すと1本にする前のテープへ", await H(A, d => /それまでの声/.test(document.getElementById("lanes").textContent) && !!document.querySelector(`#lanes .av[data-act="src"][data-id="${d}"]`), deep));
  // 9) すり替え・にせの記録・前の日付・前の版の記録は入れない
  const E = await dev("E"); await until(() => H(E, l => window.__recapp.items.has(l), lb));
  swap.add(sx); await H(E, l => location.hash = l, lb); await until(() => H(E, l => document.getElementById("sheet").dataset.view === l, lb)); await H(E, () => window.__lastPlay = null); await E.click('#tp [data-act="play"]');
  check("すり替えられた声は流さない（ほかの声は流す）", await until(() => H(E, () => window.__lastPlay && window.__lastPlay.n === 1)));
  const snd = {u: "https://blossom.primal.net/" + sx, x: sx, d: 8};
  check("書きかえた記録は入れない", await H(E, async snd => { const ev = await Sig.signEvent({kind: 4160, created_at: Math.floor(Date.now() / 1000), tags: [["t", "recapp-test"]], content: JSON.stringify({v: 6, snd})}, Sig.newKey()); ev.content = JSON.stringify({v: 6, snd: {...snd, d: 9}}); return window.__take(ev); }, snd) === false);
  check("元のテープより前の日付のものは、つながりとみなさない", await H(E, async ([a, snd]) => { const ev = await Sig.signEvent({kind: 4160, created_at: 1000, tags: [["t", "recapp-test"], ["e", a]], content: JSON.stringify({v: 6, on: a, snd})}, Sig.newKey()); await window.__take(ev); return !window.__recapp.kidsOf(a).some(k => k.id === ev.id); }, [a1, snd]));
  check("声のない記録・前の版の記録（文・♡）は入れない", await H(E, async snd => { const s = async c => window.__take(await Sig.signEvent({kind: 4160, created_at: Math.floor(Date.now() / 1000), tags: [["t", "recapp-test"]], content: JSON.stringify(c)}, Sig.newKey())); return !(await s({v: 6})) && !(await s({v: 5, t: "txt", word: "文"})) && !(await s({v: 5, t: "snd", snd})); }, snd));
  check("長すぎるひと言は60字まで、見えない文字は取りのぞく", await H(E, async snd => { const ev = await Sig.signEvent({kind: 4160, created_at: Math.floor(Date.now() / 1000), tags: [["t", "recapp-test"]], content: JSON.stringify({v: 6, snd, w: "\u202eあ".repeat(100)})}, Sig.newKey()); await window.__take(ev); const w = window.__recapp.items.get(ev.id).w; return w.length === 60 && !/\u202e/.test(w); }, snd));
  swap.clear();
  // 9b) パスキーで、ほかのブラウザでも同じあなた
  while (await A.isVisible("#sheet")) await A.click('#sheet [data-act="close"]'); await A.click('[data-act="me"]'); await A.click('[data-act="pksave"]');
  check("パスキーで守ると、封をしたかぎ（中身は読めない）が中継に置かれる", await until(() => H(A, () => /守っています/.test(document.getElementById("sheet").textContent))) && store.some(e => e.kind === 14161 && e.pubkey === (KC.c ? Buffer.from(KC.c.user).toString("hex") : "") && !e.content.includes(A_SK)));
  const G = await dev("G"); const g0 = await H(G, () => window.__recapp.ME);
  await G.click('[data-act="me"]'); await G.click('[data-act="pkrestore"]');
  await G.waitForNavigation({timeout: 15000}).catch(() => {}); await G.waitForFunction(() => window.__recapp && window.__recapp.net.up === 3);
  const g1 = await H(G, () => window.__recapp.ME), aMe = await H(A, () => window.__recapp.ME);
  check("ほかのブラウザで「パスキーで戻る」を押すと、同じあなたになる（名前とアイコンも同じ）", g1 === aMe && g1 !== g0 && await until(() => H(G, () => /^あお/.test(window.__recapp.who(window.__recapp.ME).n) && !!document.querySelector("#me img"))));
  KC.c = {id: [1, 2, 3], user: [...Buffer.from("ab".repeat(32), "hex")]};
  const G2 = await dev("G2"); await G2.click('[data-act="me"]'); await G2.click('[data-act="pkrestore"]');
  check("控えのないパスキーでは戻らない（そのまま・理由を出す）", await until(() => H(G2, () => /控えが中継に見つかりません/.test(document.getElementById("toast").textContent)), 15000));
  if (!LIVEAPP) {   // 試しのテープはテスト版だけ
  // 10) 試しのテープ（止まったら続きから・二重に入れない）
  const F = await dev("F"); await H(F, () => { localStorage.setItem("recapp-test.seed5", "1"); localStorage.setItem("recapp-test.seedp", "[\"x\",\"y\"]"); });
  let nf = -1; for (let i = 0; i < 20; i++) { await sleep(400); const x = await H(F, () => window.__recapp.items.size); if (x === nf) break; nf = x; }   // 元のテープをたずね終わって、数が落ち着いてから
  FAIL.on = true; FAIL.after = 4; await F.click('[data-act="seed"]');
  check("置き場に置けなくなったら、途中で止まり、どこで止まったかを出す", await until(() => H(F, () => /途中で止まりました：置き場に置けませんでした（(?=.*blossom\.nostr\.build 500)(?=.*blossom\.band 500)(?=.*nostr\.download 500)(?=.*cdn\.nostrcheck\.me 500)(?=.*blossom\.primal\.net 500)/.test(document.getElementById("toast").textContent)), 20000), await F.textContent("#toast"));
  FAIL.on = false; await F.click('[data-act="seed"]');
  check("もう一度押すと続きから入れ、二重に入れない（曲にいっしょ・続き・枝分かれ・ラジオのリレー・ラジオのあとに口笛のテープがつづく）", await until(() => H(F, n => { const h = window.__recapp, all = [...h.items.values()]; if (h.items.size !== n + 9) return false; const leaves = all.filter(i => !h.kidsOf(i.id).length).map(i => h.audioOf(i).length).sort(); const r = all.find(i => i.w === "深夜ラジオ。続きをどうぞ"); let x = r; for (let k = 0; k < 5 && h.kidsOf(x.id).length; k++) x = h.kidsOf(x.id)[0]; return all.some(i => h.kidsOf(i.id).length === 2) && leaves.includes(4) && leaves.includes(2) && h.nextOf(x.id).length === 1 && h.who(all.find(i => i.w === "深夜ラジオ。続きをどうぞ").pk).n === "DJよる" && all.some(i => i.w === "深夜ラジオ。続きをどうぞ"); }, nf), 25000));
    // はじめからやり直す（テスト版だけ）：この端末のかぎ・名前・覚えていることを消して、はじめて開いたときに戻る
    const me0 = await H(F, () => window.__recapp.ME);
    await F.click('[data-act="reset"]');
    check("はじめからやり直す：1回目は確かめるだけ（送った記録は残ると書く）", /送った記録は残ります/.test(await F.textContent('[data-act="reset"]')) && await H(F, m => window.__recapp.ME === m, me0));
    await Promise.all([F.waitForNavigation(), F.click('[data-act="reset"]')]); await F.waitForFunction(() => window.__recapp && window.__recapp.net.up === 3);
    check("はじめからやり直す：2回目で、この端末のテスト版を消して新しい人に（試しのテープの覚えも消える）", await until(() => H(F, m => window.__recapp.ME !== m && !Object.keys(localStorage).some(k => k.startsWith("recapp-test.seed")) && window.__recapp.items.size > 0, me0), 15000));
  } else check("運用版には「試しのテープ」がない", !(await A.$('[data-act="seed"]')) && !/テスト版/.test(await A.textContent("header")));
  { // 公開・非公開・自分だけ：非公開と自分だけは、ひと言も音も鍵をかけて置く。鍵はリンクの # の後ろだけ
    const P1 = await dev("P1", false), P2 = await dev("P2", false);
    const rec1 = async (p, scope) => { await p.click('[data-act="new"]'); await p.click('[data-act="rec"]'); await until(() => H(p, () => !!document.getElementById("mtr"))); await sleep(1500); await p.click('[data-act="recstop"]'); await until(() => H(p, () => !!document.querySelector('#tp [data-act="post"]')), 30000); if (scope) await p.click(`#tp [data-act="scope"][data-v="${scope}"]`); await p.fill("#dw", "ないしょの歌"); return send(p); };
    await H(P1, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1});
    const up0 = uploads.length, pv = await rec1(P1, "priv");
    const ev = store.find(e => e.id === pv), zr = (ev.tags.find(t => t[0] === "z") || [])[1];
    check("非公開で送ると、記録の中身は鍵のかかった文字だけ（ひと言・音の場所も読めない）・どのテープの続きかも書かない", !!zr && !/ないしょ|snd|blossom|"w"/.test(ev.content) && Object.keys(JSON.parse(ev.content)).join() === "v,k,y" && !ev.tags.some(t => t[0] === "e"), ev.content.slice(0, 80));
    const nb = uploads.slice(up0).map(u => blobs.get(u.x).body);
    check("置き場に置く音も、鍵をかけた箱（MP4 の形・中身は音のファイルに見えない）", nb.length === 1 && nb.every(b => b.slice(4, 8).toString() === "ftyp" && !b.includes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) && !b.includes(Buffer.from("RIFF")) && !b.includes(Buffer.from("OpusHead"))), String(nb.length));
    check("非公開のテープの上には、鍵の印と「非公開」", await H(P1, () => /非公開/.test(document.querySelector(".scb").textContent)));
    await H(P1, () => window.__recapp.setPH(0)); await P1.click('#tp [data-act="play"]');
    check("送った人は、そのまま聞ける（取って、指紋を確かめ、端末で開く）", await until(() => H(P1, () => window.__recapp.play()), 10000)); await P1.click('#tp [data-act="stop"]');
    await P1.evaluate(() => { window.__sh = ""; navigator.share = async o => { window.__sh = o.url; }; }); await P1.click('[data-act="share"]'); await P1.click('#shp [data-act="shlink"]');
    const link = await H(P1, () => window.__sh), lk = /#([A-Za-z0-9_-]{11})-([A-Za-z0-9_-]{43})$/.exec(link || "");
    check("共有のリンクには、短いテープの印のあとに鍵（# の後ろ）", !!lk && Buffer.from(lk[1], "base64url").toString("hex") === pv.slice(0, 16), link);
    await sleep(800);
    check("リンクを持たない人には、一覧にも出ず、開けない", await H(P2, v => !window.__recapp.items.has(v) && !document.querySelector(`#list [data-open="${v}"]`), pv));
    await H(P2, h => location.hash = h, link.split("#")[1]);
    check("リンクを開くと、そのテープが開き、アドレスからは鍵が消える", await until(() => H(P2, v => document.getElementById("sheet").dataset.view === v && location.hash === "#" + v && window.__recapp.items.get(v).w === "ないしょの歌", pv), 10000));
    await H(P2, () => { window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1}; window.__recapp.setPH(3); });
    await P2.click('#tp [data-act="rec"]'); await until(() => H(P2, () => !!document.getElementById("mtr"))); await sleep(1200); await P2.click('[data-act="recstop"]'); await until(() => H(P2, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    check("非公開のテープの上に録るときは、範囲を選ばない（同じ非公開のまま）", await H(P2, () => !document.querySelector('#tp [data-act="scope"]')));
    const c2 = await send(P2), ev2 = store.find(e => e.id === c2);
    check("その上に録った声も、同じ鍵の非公開（鍵のかかった中身・同じ印）", (ev2.tags.find(t => t[0] === "z") || [])[1] === zr && Object.keys(JSON.parse(ev2.content)).join() === "v,k,y");
    check("送った人にも、上に録られた新しいテープが届き、2つの声で聞ける", await until(() => H(P1, ([v, c]) => { const it = window.__recapp.items.get(c); return !!it && window.__recapp.parentOf(it) && window.__recapp.parentOf(it).id === v && window.__recapp.audioOf(it).length === 2; }, [pv, c2]), 10000));
    check("リンクを持たない人（ほかの試しの端末）には、上に録ったテープも見えない", await H(A, ([v, c]) => !window.__recapp.items.has(v) && !window.__recapp.items.has(c), [pv, c2]));
    // 鍵のない人が、非公開のテープの「続き」を公開で書いても、非公開の声は入らない
    const fk = await H(A, async v => { const k = Sig.newKey(), e = await Sig.signEvent({kind: 4160, created_at: Math.floor(Date.now() / 1000), tags: [["t", "recapp-test"]], content: JSON.stringify({v: 6, on: v, off: [], mx: {}, w: "のぞき"})}, k); return e; }, pv);
    await H(P1, e => window.__take(e), fk);
    check("公開のテープから、非公開のテープを元にはできない（声が漏れない）", await H(P1, ([v, id]) => { const it = window.__recapp.items.get(id); return !it || !window.__recapp.parentOf(it); }, [pv, fk.id]));
    // 自分だけ
    await P1.click('[data-act="close"]'); const sf = await rec1(P1, "self"), evs = store.find(e => e.id === sf);
    check("自分だけで送ると、鍵のかかった中身で、リンクの共有はない・「自分だけ」と出る", Object.keys(JSON.parse(evs.content)).join() === "v,k,y" && (evs.tags.find(t => t[0] === "z") || [])[1] !== zr && await (async () => { await P1.click('[data-act="share"]'); const r = await H(P1, () => !document.querySelector('#shp [data-act="shlink"]') && /自分だけ/.test(document.querySelector(".scb").textContent)); await P1.click('[data-act="share"]'); return r; })());
    check("つぎに新しいテープを録るときは、前に選んだ範囲（自分だけ）から", await (async () => { await P1.click('[data-act="close"]'); await P1.click('[data-act="new"]'); await P1.click('[data-act="rec"]'); await until(() => H(P1, () => !!document.getElementById("mtr"))); await sleep(800); await P1.click('[data-act="recstop"]'); await until(() => H(P1, () => !!document.querySelector('#tp [data-act="post"]')), 30000); const v = await H(P1, () => document.querySelector('#tp [data-act="scope"].on').dataset.v); await P1.click('#tp [data-act="retake"]'); return v === "self"; })());
    await P1.click('[data-act="close"]');
    check("録りなおしたあとの ← で、ちゃんと閉じる", await H(P1, () => document.getElementById("sheet").hidden), await H(P1, () => document.getElementById("sheet").innerHTML.slice(0, 200)));
    // 同じかぎを戻した別の端末（パスキーで戻したのと同じ）：自分だけのテープも、作った非公開のテープも開ける（鍵の控えを自分だけの鍵で封じて置いてある）
    const sk1 = await H(P1, () => localStorage.getItem("recapp-test.sk"));
    const P3 = await dev("P3", false, "", new Function(`try { localStorage.setItem("recapp-test.sk", ${JSON.stringify(sk1)}); } catch (e) {}`));
    check("同じかぎの別の端末でも、自分だけのテープと、作った非公開のテープが開ける", await until(() => H(P3, ([a, b, c]) => { const I = window.__recapp.items; return I.has(a) && I.has(b) && I.has(c) && I.get(a).w === "ないしょの歌"; }, [sf, pv, c2]), 15000));
    check("ほかの人には、自分だけのテープは見えない", await H(P2, v => !window.__recapp.items.has(v), sf));
    // 🗑 消す
    const go = async (p, v) => { await H(p, v => location.hash = v, v); await until(() => H(p, v => document.getElementById("sheet").dataset.view === v, v)); };
    await go(P1, c2);
    await P1.click('#sheet .bar [data-act="dots"]'); check("ほかの人のテープの ･･･ には、消すがない（かくす・通報はある）", await H(P1, () => !document.querySelector('#menu [data-act="del"]') && !!document.querySelector('#menu [data-act="hide"]'))); await P1.click('#sheet .bar [data-act="dots"]');
    const fd = await H(P2, async c => Sig.signEvent({kind: 5, created_at: Math.floor(Date.now() / 1000), tags: [["t", "recapp-test"], ["e", c]], content: ""}, Sig.newKey()), c2); await H(P1, e => window.__take(e), fd);
    check("ほかの人が消すように頼んでも、消えない", await H(P1, c => window.__recapp.items.has(c), c2));
    await go(P1, pv); const pvx = await H(P1, v => window.__recapp.items.get(v).snd.x, pv);
    await pick(P1, 'del');
    check("消すは、1回目は確かめるだけ（もう一度押すと消す）", await H(P1, v => window.__recapp.items.has(v) && /もう一度/.test(document.getElementById("toast").textContent), pv));
    await pick(P1, 'del');
    check("2回目で消える：画面を閉じ、一覧からも消える", await until(() => H(P1, v => !window.__recapp.items.has(v) && document.getElementById("sheet").hidden && !document.querySelector(`#list [data-open="${v}"]`), pv)));
    check("中継にも消すように頼み（本人の署名）、中継から消える", await until(() => store.every(e => e.id !== pv) && store.some(e => e.kind === 5 && e.pubkey === ev.pubkey && e.tags.some(t => t[0] === "e" && t[1] === pv))));
    check("置き場にも、置いた2か所それぞれに、本人の許可で音を消すように頼み、消える", await until(() => dels.filter(d => d.endsWith("/" + pvx)).length === 2 && !blobs.has(pvx)) && badDel.length === 0, dels.join(" "));
    check("ほかの人の画面からも消え、上に録った人のテープは、その人の声だけで残る", await until(() => H(P2, ([v, c]) => !window.__recapp.items.has(v) && window.__recapp.items.has(c) && window.__recapp.audioOf(window.__recapp.items.get(c)).length === 1, [pv, c2]), 10000));
    check("同じかぎの別の端末からも消える", await until(() => H(P3, v => !window.__recapp.items.has(v), pv), 10000));
    const P4 = await dev("P4", false, "#" + link.split("#")[1]);
    check("あとから来た人には、消したテープは出てこない（リンクがあっても）", await sleep(1500).then(() => H(P4, v => !window.__recapp.items.has(v), pv)));
    // 中継も置き場も消すのを断ったとき：鍵を捨てたので、残っていても、もうだれも開けない
    RELAY.noDel = true; FAIL.noDel = true;
    const kv = await (async () => { await P2.click('[data-act="close"]'); await H(P2, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1}); await P2.click('[data-act="new"]'); await P2.click('[data-act="rec"]'); await until(() => H(P2, () => !!document.getElementById("mtr"))); await sleep(1200); await P2.click('[data-act="recstop"]'); await until(() => H(P2, () => !!document.querySelector('#tp [data-act="post"]')), 30000); await P2.click('#tp [data-act="scope"][data-v="priv"]'); return send(P2); })();
    const kz = (store.find(e => e.id === kv).tags.find(t => t[0] === "z") || [])[1], kb = () => store.filter(e => e.kind === 34163 && e.pubkey === store.find(x => x.id === kv).pubkey && e.tags.some(t => t[0] === "d" && t[1] === kz));
    check("非公開のテープは、1本ずつ別の鍵。鍵は「鍵の束」（範囲の鍵で封をした、差しかえ式の記録）に入れる", kb().length === 1 && Object.keys(JSON.parse(kb()[0].content)).join() === "v,z" && !/[0-9a-f]{64}/.test(kb()[0].content));
    const kx = await H(P2, v => window.__recapp.items.get(v).snd.x, kv);
    await P2.evaluate(() => { window.__sh = ""; navigator.share = async o => { window.__sh = o.url; }; }); await P2.click('[data-act="share"]'); await P2.click('#shp [data-act="shlink"]'); const klink = await H(P2, () => window.__sh);
    const P5 = await dev("P5", false, "#" + klink.split("#")[1]);
    check("（リンクを受け取った人は、開いて聞ける）", await until(() => H(P5, v => window.__recapp.items.has(v), kv), 10000));
    const kb0 = kb()[0].id; await pick(P2, 'del'); await pick(P2, 'del');
    check("消すと、鍵の束から鍵を外して差しかえる（中継には新しい束だけが残る）", await until(() => kb().length === 1 && kb()[0].id !== kb0 && store.some(e => e.id === kv)));
    check("中継が消すのを断っても（テープの記録が残っていても）、受け取っていた人の画面からも消える", await until(() => H(P5, v => !window.__recapp.items.has(v), kv), 10000));
    check("置き場が消すのを断っても、残るのは鍵のかかった箱だけ（中身は音に見えない）", blobs.has(kx) && blobs.get(kx).body.slice(4, 8).toString() === "ftyp" && !blobs.get(kx).body.includes(Buffer.from("OpusHead")));
    const P6 = await dev("P6", false, "#" + klink.split("#")[1]);
    check("あとからリンクで来た人には、記録が残っていても、そのテープは出てこない（鍵がない）", await sleep(2000).then(() => H(P6, v => !window.__recapp.items.has(v), kv)) && store.some(e => e.id === kv));
    RELAY.noDel = false; FAIL.noDel = false;
  }
  { // 1分ずつに刻む（試験では2秒ずつ・先に待つのは1秒ぶん）：すぐ鳴りはじめ、途中からは近くだけ取り、つなぎ目は音が乱れない
    const Q = await dev("Q", false, "", () => { window.HAKABA_TEST = {chunk: 2, win: 1000}; });
    await H(Q, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, tone: .2});
    const u0 = uploads.length; await Q.click('[data-act="new"]'); await Q.click('[data-act="rec"]'); await until(() => H(Q, () => !!document.getElementById("mtr"))); await sleep(7000); await Q.click('[data-act="recstop"]'); await until(() => H(Q, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    const qv = await send(Q), qe = JSON.parse(store.find(e => e.id === qv).content), N = Math.ceil(qe.snd.d / 2 - 1e-6);
    check("長い音は切れ端に刻んで置く（長さどおりの数・1つ目は記録の指紋と同じ・どれも置き場にある）", qe.snd.q === 2 && N >= 3 && qe.snd.c.length === N && qe.snd.c[0].x === qe.snd.x && qe.snd.c.every(c => blobs.has(c.x) && c.m.length >= 1) && uploads.length - u0 === N, JSON.stringify({d: qe.snd.d, n: qe.snd.c && qe.snd.c.length}));
    const sn = await H(Q, async id => { const sr = window.__recapp.ac().sampleRate, y = await window.__recapp.render(id, sr), x = window.__lastPackX; let best = -1, bd = 0; for (let d = -1500; d < 1500; d++) { let s = 0; for (let i = 3000; i < 80000; i++) s += x[i] * y[i + d]; if (s > best) { best = s; bd = d; } }
      const snr = (a, b) => { let e = 0, n = 0; for (let i = Math.max(0, a, -bd); i < b && i < x.length && i + bd < y.length; i++) { const r = y[i + bd] - x[i]; e += r * r; n += x[i] * x[i]; } return Math.round(10 * Math.log10(n / Math.max(e, 1e-12)) * 10) / 10; };
      const all = snr(3000, x.length - sr), bnd = []; for (let k = 1; k * 2 < x.length / sr - .5; k++) bnd.push(snr(k * 2 * sr - 1440, k * 2 * sr + 1440)); return {bd, all, bnd}; }, qv);
    check("切れ端をつないで鳴らしても、ずれず（1ms 以内）、つなぎ目で音が乱れない（つなぎ目のまわりも、ほかと同じくらいきれい）", Math.abs(sn.bd) <= 44 && sn.all >= 25 && sn.bnd.length >= 2 && Math.min(...sn.bnd) >= sn.all - 3, JSON.stringify(sn));
    await H(Q, () => { window.__recapp.setPH(0); window.__lastPlay = null; }); await Q.click('#tp [data-act="play"]'); await until(() => H(Q, () => window.__recapp.play()));
    check("▶ は、はじめの切れ端だけそろえば鳴りはじめる（残りは流しながら取る）", await H(Q, n => window.__lastPlay.n === 1 && window.__lastPlay.rest === n - 1, N), JSON.stringify(await H(Q, () => window.__lastPlay)));
    check("残りの切れ端は、鳴らす時刻に間に合って、つづけて鳴る", await until(() => H(Q, n => window.__lastPlay.later === n - 1, N), 15000) && await H(Q, () => window.__lastPlay.late === 0), JSON.stringify(await H(Q, () => window.__lastPlay)));
    await Q.click('#tp [data-act="stop"]');
    await H(Q, () => { window.__recapp.setPH(5); window.__lastPlay = null; }); await Q.click('#tp [data-act="play"]'); await until(() => H(Q, () => window.__recapp.play()));
    check("途中から聞くと、その位置より前の切れ端は取らない", await H(Q, n => window.__lastPlay.n + window.__lastPlay.rest === n - 2 && window.__lastPlay.n <= 2, N), JSON.stringify(await H(Q, () => window.__lastPlay)));
    await Q.click('#tp [data-act="stop"]');
    // 刻んだテープ（ふつうの音：はっきりした音の頭がある）の上に録る
    await H(Q, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1, tone: .05});   /* 切れ目なく鳴る音（つなぎ目のところが無音だと、差し引きを測れない） */ await Q.click('[data-act="close"]'); await Q.click('[data-act="new"]'); await Q.click('[data-act="rec"]'); await until(() => H(Q, () => !!document.getElementById("mtr"))); await sleep(6000); await Q.click('[data-act="recstop"]'); await until(() => H(Q, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    await Q.click('#tp [data-act="scope"][data-v="pub"]'); const qb = await send(Q);
    check("（ふつうの音のテープも刻まれている）", await H(Q, v => !!window.__recapp.items.get(v).snd.c, qb));
    await H(Q, () => { window.__simCfg = {spk: .03, mic: .015, bleed: .4}; window.__recapp.setPH(0); window.__lastPlay = null; });
    await Q.click('#tp [data-act="rec"]'); await until(() => H(Q, () => !!document.getElementById("mtr"))); await sleep(5000); await Q.click('[data-act="recstop"]'); await until(() => H(Q, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    const qr = await H(Q, () => { const d = window.__recapp.draft().snd, T = window.__lastTake; return {how: T.how, cut: Math.round((__db(T.raw, d.sr, 1.9, 2.3) - __db(d.pcm, d.sr, 1.9, 2.3)) * 10) / 10, later: window.__lastPlay.later}; });
    check("刻んだテープの上に録っても、ずれ合わせと、流れた音の差し引きが効く（つなぎ目をまたいでも 10dB 以上）", qr.how === "聞こえた音" && qr.cut >= 10 && qr.later >= 1, JSON.stringify(qr));
    await Q.click('#tp [data-act="retake"]'); await pick(Q, 'del'); await pick(Q, 'del'); await H(Q, v => location.hash = v, qv); await until(() => H(Q, v => document.getElementById("sheet").dataset.view === v, qv));
    await pick(Q, 'del'); await pick(Q, 'del');
    check("消すと、切れ端もすべて消すように頼む（1本目）", await until(() => qe.snd.c.every(c => !blobs.has(c.x))));
    await H(Q, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, tone: .2, solo: 1}); await Q.click('[data-act="new"]'); await Q.click('[data-act="rec"]'); await until(() => H(Q, () => !!document.getElementById("mtr"))); await sleep(5000); await Q.click('[data-act="recstop"]'); await until(() => H(Q, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    await Q.click('#tp [data-act="scope"][data-v="priv"]'); if (process.env.SHOT) await Q.screenshot({path: process.env.SHOT.replace(".png", "a.png")}); const pq = await send(Q); if (process.env.SHOT) await Q.screenshot({path: process.env.SHOT.replace(".png", "b.png")}); const pqs = await H(Q, v => window.__recapp.items.get(v).snd, pq);
    check("非公開でも刻める：どの切れ端も鍵をかけた箱", pqs.c.length >= 2 && pqs.c.every(c => blobs.get(c.x).body.slice(4, 8).toString() === "ftyp"));
    await H(Q, () => { window.__recapp.setPH(0); window.__lastPlay = null; }); await Q.click('#tp [data-act="play"]');
    check("非公開の刻んだテープも、はじめの切れ端で鳴りはじめ、残りも開いてつづけて鳴る", await until(() => H(Q, n => window.__lastPlay && window.__lastPlay.n === 1 && window.__lastPlay.later === n - 1 && window.__lastPlay.late === 0, pqs.c.length), 15000));
    await Q.click('#tp [data-act="stop"]'); await pick(Q, 'del'); await pick(Q, 'del');
    qe.snd.c = pqs.c;
    check("消すと、切れ端もすべて消すように頼む", await until(() => qe.snd.c.every(c => !blobs.has(c.x))));
  }
  { // 📁 ファイルから入れる（音・動画の音）と、音のファイルにする（保存・送る）。どちらも端末の中だけ
    const I = await dev("I", false, "", () => { window.HAKABA_TEST = {chunk: 2, win: 1000}; });
    await I.click('[data-act="new"]');
    check("「ファイルから入れる」は、録るボタンの列でなく ⤴ の中にある（新しいテープでも）", await H(I, () => !document.querySelector('#tp [data-act="file"]') && !document.querySelector('#shp [data-act="file"]')) && (await I.click('.bar [data-act="share"]'), await H(I, () => !!document.querySelector('#shp [data-act="file"]') && document.querySelector('.bar [data-act="share"]').getAttribute("aria-expanded") === "true" && /えらんでください/.test(document.getElementById("shp").textContent))));
    await I.evaluate(() => { const i = document.getElementById("fi"); window.__fiClicked = 0; i.click = () => { window.__fiClicked++; }; });
    await I.click('#shp [data-act="file"]'); check("選ぶと、板が閉じてファイルを選ぶ画面になる", await H(I, () => window.__fiClicked === 1 && document.getElementById("shp").hidden));
    const u0 = uploads.length; await I.setInputFiles("#fi", "/tmp/rc_in.wav");
    check("音のファイルを入れると、左右のまま取り込み、✓ 送るが出る（「取り込みました」）", await until(() => H(I, () => !!document.querySelector('#tp [data-act="post"]') && /取り込みました/.test(document.getElementById("hint").textContent) && window.__lastImport.C === 2 && Math.abs(window.__lastImport.d - 5) < .2), 20000), JSON.stringify(await H(I, () => window.__lastImport)));
    check("ファイルを入れた画面でも、そのまま名前を決められる（テープの名前の欄）", await H(I, () => { const i = document.getElementById("dw"); return !!i && /テープの名前/.test(i.placeholder); }));
    await I.fill("#dw", "入れた曲");
    await I.click('#tp [data-act="play"]'); check("送る前に ▶ で聞ける", await until(() => H(I, () => window.__recapp.play()), 8000)); await I.click('#tp [data-act="stop"]');
    const iv = await send(I), ie = JSON.parse(store.find(e => e.id === iv).content);
    check("入れたテープは、決めた名前になる", ie.w === "入れた曲");
    const och = b => { const i = b.indexOf("OpusHead"); return i < 0 ? 0 : b[i + 9]; };
    check("送ると、長いので切れ端に刻み、どの切れ端も左右2つの音のまま", ie.snd.c && ie.snd.c.length === 3 && ie.snd.c.every(c => och(blobs.get(c.x).body) === 2), JSON.stringify(ie.snd));
    await H(I, () => window.__recapp.setPH(1)); await I.setInputFiles("#fi", "/tmp/rc_in.webm");
    check("動画を入れると、音だけを取り出して、いまの位置（1秒目）に置く", await until(() => H(I, () => window.__lastImport && Math.abs(window.__lastImport.d - 4) < .3 && window.__recapp.draft().P === 1 && !!document.querySelector('#tp [data-act="post"]')), 20000), JSON.stringify(await H(I, () => window.__lastImport)));
    const iv2 = await send(I);
    check("動画の音を重ねたテープ：声が2本（はじめのファイル＋動画の音、1秒目から）", await H(I, v => { const a = window.__recapp.audioOf(window.__recapp.items.get(v)); return a.length === 2 && Math.abs(a[1].o - 1000) < 30; }, iv2));
    await I.setInputFiles("#fi", "/tmp/rc_in.txt");
    check("音でないファイルは、取り込まずに知らせる", await until(() => H(I, () => /取り出せませんでした/.test(document.getElementById("toast").textContent) && !window.__recapp.draft())));
    // 音のファイルにする
    await I.click('[data-act="share"]');
    if (process.env.SHOT) { await sleep(200); await I.screenshot({path: process.env.SHOT.replace(".png", "s.png")}); }
    check("共有を押すと「リンクを送る」「音のファイルにする」「ファイルから入れる」", await H(I, () => !!document.querySelector('#shp [data-act="shlink"]') && !!document.querySelector('#shp [data-act="shfile"]') && !!document.querySelector('#shp [data-act="file"]')));
    await I.click('#shp [data-act="shfile"]');
    check("いま聞いている形の音のファイルができる（小さくまとめた形：AAC か Opus。送る・保存する）", await until(() => H(I, () => !!document.querySelector('#shp [data-act="shsave"]') && !!window.__lastExport && /\.(m4a|webm)$/.test(window.__lastExport.name)), 30000), JSON.stringify(await H(I, () => window.__lastExport)));
    const [dl] = await Promise.all([I.waitForEvent("download"), I.click('#shp [data-act="shsave"]')]); const dp = await dl.path(), db = fs.readFileSync(dp);
    const ex = await H(I, async b => { const u = Uint8Array.from(atob(b), c => c.charCodeAt(0)), a = await new AudioContext().decodeAudioData(u.buffer); let e1 = 0, e2 = 0; const L = a.getChannelData(0); for (let i = 0; i < a.sampleRate; i++) e1 += L[Math.round(1.5 * a.sampleRate) + i] ** 2; return {ch: a.numberOfChannels, d: Math.round(a.duration * 10) / 10, e: e1 > 0}; }, db.toString("base64"));
    check("保存すると、テープの名前のファイルが端末に入り、左右2つ・テープの長さ（5秒）で鳴る", /\.(m4a|webm|wav)$/.test(dl.suggestedFilename()) && ex.ch === 2 && Math.abs(ex.d - 5) < .4 && ex.e, dl.suggestedFilename() + " " + JSON.stringify(ex));
    await I.evaluate(() => { window.__shf = null; navigator.canShare = () => true; navigator.share = async o => { window.__shf = o.files && o.files[0] && {name: o.files[0].name, size: o.files[0].size}; }; });
    await I.click('#shp [data-act="shsend"]');
    check("送るを押すと、端末の送る画面に音のファイルを渡す", await until(() => H(I, () => !!window.__shf && window.__shf.size > 1000)));
    // 自分だけのテープ：リンクはなく、音のファイルにはできる
    await I.click('[data-act="close"]'); await I.click('[data-act="new"]'); await I.setInputFiles("#fi", "/tmp/rc_in.wav"); await until(() => H(I, () => !!document.querySelector('#tp [data-act="post"]')), 20000);
    await I.click('#tp [data-act="scope"][data-v="self"]'); await send(I); await I.click('[data-act="share"]');
    check("自分だけのテープは、リンクはなく、音のファイルにはできる（鍵がかからない注意つき）", await H(I, () => !document.querySelector('#shp [data-act="shlink"]') && !!document.querySelector('#shp [data-act="shfile"]') && /鍵がかかりません/.test(document.getElementById("shp").textContent)));
  }
  { // ご案内は #info でだれでも開ける（はじめての人には、注意つきの同じもの）
    const G2 = await dev("G2", false, "#info");
    if (process.env.SHOT) { await sleep(300); await G2.screenshot({path: process.env.SHOT.replace(".png", "i.png"), fullPage: true}); }
    check("#info で、ご案内が開く", await until(() => H(G2, () => !document.getElementById("sheet").hidden && /だれが聞けるか/.test(document.getElementById("sheet").textContent))));
  }
  { // はじめての人がリンクから来ると：注意を読んで「はじめる」を押せば、そのテープが開き、そのまま ● で録れる（登録はいらない）
    const N = await dev("N", true, "#" + v1);
    check("リンクから来たはじめての人にも、まず注意が出る", await until(() => H(N, () => /18歳未満/.test(document.getElementById("sheet").textContent)), 10000));
    await N.click('[data-act="first"]');
    check("「はじめる」で、リンクのテープがそのまま開き、● で録れる", await until(() => H(N, v => document.getElementById("sheet").dataset.view === v && !!document.querySelector('#tp [data-act="rec"]') && location.hash === "#" + v, v1)));
  }
  { // 1本は10分まで。過ぎると、そこまでを新しいテープとして送り、録音は止めずに続きへ（試験では2秒にして確かめる）
    const G = await dev("G", false, "", () => { window.HAKABA_TEST = {recmax: 2}; });
    check("運用の録音は1本10分まで", /RECMAX = T\.recmax \|\| 600,/.test(fs.readFileSync(path.join(ROOT, LIVEAPP ? "index.html" : "test/index.html"), "utf8")));
    const mine = () => H(G, () => [...window.__recapp.items.values()].filter(i => i.pk === window.__recapp.ME && i.snd).sort((a, b) => a.snd.o - b.snd.o).map(i => ({id: i.id, on: i.on || "", o: i.snd.o, d: i.snd.d})));
    await H(G, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1, tone: .05}); /* 切れ目なく鳴る音（無音で頭が詰まると、すきまに見える） */ await G.click('[data-act="new"]'); await G.click('[data-act="rec"]');
    const gotTwo = await until(async () => (await mine()).length >= 2, 30000);
    check("区切りの長さを過ぎると、そこまでを新しいテープとして送り、録音は止めずに続ける", gotTwo && await H(G, () => !!document.getElementById("mtr") && !document.querySelector('#tp [data-act="post"]')), JSON.stringify(await mine()));
    await sleep(700); await G.click('[data-act="recstop"]'); await until(() => H(G, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    const n0 = (await mine()).length; await G.click('#tp [data-act="post"]'); await until(async () => (await mine()).length === n0 + 1, 30000);
    const T3 = await mine();
    check("区切ったテープは、前のテープの続きとして順につながる（それぞれ前のテープの上）", T3.length >= 3 && T3.every((t, i) => i === 0 ? t.on === "" : t.on === T3[i - 1].id), JSON.stringify(T3));
    check("区切ったテープは、決めた長さを超えない", T3.slice(0, -1).every(t => t.d <= 2.05), JSON.stringify(T3.map(t => t.d)));
    check("区切りの前後で、すきまも重なりもほとんどない（0.15秒以内）", T3.slice(1).every((t, i) => Math.abs(t.o - (T3[i].o + T3[i].d * 1000)) <= 150), JSON.stringify(T3.map(t => [t.o, t.d])) + JSON.stringify(await H(G, () => window.__splits)));
  }
  { // 送る順番待ち：置き場に置けないあいだも録音は止めず、区切りのテープと最後のテープを順番待ちに。つながったら古い順に、続きとして送る
    const Q = await dev("Q", false, "", () => { window.HAKABA_TEST = {recmax: 2}; });
    const mine = () => H(Q, () => [...window.__recapp.items.values()].filter(i => i.pk === window.__recapp.ME && i.snd).sort((a, b) => a.snd.o - b.snd.o).map(i => ({id: i.id, on: i.on || "", o: i.snd.o, d: i.snd.d})));
    FAIL.on = true; FAIL.after = 0;
    await H(Q, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1, tone: .05}); /* 切れ目なく鳴る音（無音で頭が詰まると、すきまに見える） */ await Q.click('[data-act="new"]'); await Q.click('[data-act="rec"]');
    const q2 = await until(() => H(Q, () => window.__recapp.qn() >= 2), 40000);
    check("順番待ち：置き場に置けなくても、録音は止まらず、区切りのテープが順番待ちにたまる", q2 && await H(Q, () => !!document.getElementById("mtr")) && (await mine()).length === 0, String(await H(Q, () => window.__recapp.qn())));
    await sleep(600); await Q.click('[data-act="recstop"]'); await until(() => H(Q, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    const n0 = await H(Q, () => window.__recapp.qn()); await Q.click('#tp [data-act="post"]'); await until(() => H(Q, n => window.__recapp.qn() === n + 1, n0), 30000);
    check("順番待ち：最後のテープも ✓ で順番待ちに入る（そう知らせる）", /送る順番待ちに入れました/.test(await H(Q, () => document.getElementById("toast").textContent)));
    while (await Q.isVisible("#sheet")) await Q.click('[data-act="close"]');
    check("順番待ち：一覧の上に「送る順番待ち n本」と出る", await H(Q, n => { const l = document.querySelector("#list .qline"); return !!l && l.textContent.includes(`送る順番待ち ${n}本`); }, n0 + 1));
    await Q.reload(); await until(() => H(Q, () => !!window.__recapp && window.__recapp.qn() > 0), 15000);
    check("順番待ち：開きなおしても、順番待ちは消えない（この端末にしまってある）", await H(Q, n => window.__recapp.qn() === n, n0 + 1));
    FAIL.on = false; await H(Q, () => window.dispatchEvent(new Event("online")));
    await until(async () => (await mine()).length === n0 + 1 && await H(Q, () => window.__recapp.qn() === 0), 60000);
    const T = await mine();
    check("順番待ち：つながったら、古い順に送り、それぞれ前のテープの続きになる", T.length === n0 + 1 && T.every((t, i) => i === 0 ? t.on === "" : t.on === T[i - 1].id), JSON.stringify(T));
    check("順番待ち：区切りの前後で、すきまも重なりもほとんどない（0.15秒以内）", T.slice(1).every((t, i) => Math.abs(t.o - (T[i].o + T[i].d * 1000)) <= 150), JSON.stringify(T.map(t => [t.o, t.d])));
    check("順番待ち：送り終わると、一覧の「送る順番待ち」は消える", await until(() => H(Q, () => { window.__recapp.draw(); return !document.querySelector("#list .qline"); })));
    // ふつうの ✓ が送れなかったときも、順番待ちへ
    FAIL.on = true; FAIL.after = 0; await H(Q, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1}); while (await Q.isVisible("#sheet")) await Q.click('[data-act="close"]'); await Q.click('[data-act="new"]'); await recFor(Q, 900); await Q.click('#tp [data-act="post"]');
    check("順番待ち：ふつうの ✓ が送れなかったときも、順番待ちに入れる（そう知らせる）", await until(() => H(Q, () => window.__recapp.qn() === 1 && /送れなかったので、送る順番待ちに入れました/.test(document.getElementById("toast").textContent)), 60000));
    FAIL.on = false; await H(Q, () => window.dispatchEvent(new Event("online")));
    check("順番待ち：つながったら送れる", await until(async () => (await mine()).length === n0 + 2 && await H(Q, () => window.__recapp.qn() === 0), 60000));
  }
  { // 電波がなくても開ける（アプリの画面をこの端末にしまう）
    const W = await dev("W", false, "", () => { window.HAKABA_TEST = {sw: 1}; });
    const ok = await until(() => H(W, () => navigator.serviceWorker && navigator.serviceWorker.ready.then(r => !!r.active)), 20000);
    await W.reload(); await until(() => H(W, () => !!navigator.serviceWorker.controller), 15000);
    await W.context().setOffline(true); let opened = false; try { await W.reload({timeout: 15000}); opened = await until(() => H(W, () => !!document.getElementById("list") && !!window.__recapp), 15000); } catch (e) {}
    check("電波がなくても、アプリの画面が開く", ok && opened);
    await W.context().setOffline(false);
  }
  check("置き場には、2つ同時に置く（写しが2つ）・置く許可はどれも通る（この置き場あての server を書く）", badAuth.length === 0 && uploads.every(u0 => puts.length >= 2) && await H(A, () => [...window.__recapp.items.values()].filter(i => i.snd && i.pk === window.__recapp.ME).every(i => i.snd.m.length === 2)));
  check("置き場のほかに、外のサイトには何も読み込まない", outside.length === 0, outside.slice(0, 3).join(" "));
  check("記録は、このアプリの目印のついたものだけ", store.every(e => (e.tags || []).some(t => t[0] === "t" && t[1] === "recapp-test")));
  check("本物の中継へは0本", realSockets === 0);
  check("画面のエラーがない", errs.length === 0, errs.join(" / "));
  // 人が増えたときのそなえ・いたずらへのそなえ
  { const NSX = LIVEAPP ? "recapp" : "recapp-test", nowS = () => Math.floor(Date.now() / 1000);
    // 1) 2回目に開くときは、この端末にある分より新しいもの（1時間前から）だけをたずねる
    const S1 = await dev("S1", false, "", () => { window.HAKABA_TEST = Object.assign(window.HAKABA_TEST || {}, {syncmin: 1}); });
    await sleep(1500); check("署名の確かめは裏側（Worker）で動いている", await H(S1, () => window.__recapp.vw()));
    const t1 = Date.now(); await S1.reload(); await S1.waitForFunction(() => window.__recapp && window.__recapp.net.up === 3); await sleep(800);
    const sy = await H(S1, () => ({...window.__recapp.SYNC})), rq = RELAY.reqs.filter(r => r.at >= t1 && ["all", "who", "del", "lnk"].includes(r.id));
    check("2回目に開くときは、手元より新しい分（1時間前から）だけを中継にたずねる", rq.length >= 4 && rq.filter(r => r.id === "all").every(r => r.f.since === sy[4160] - 3600) && rq.filter(r => r.id === "who").every(r => r.f.since === sy[14160] - 3600), JSON.stringify({sy, f: rq.slice(0, 4).map(r => [r.id, r.f.since])}));
    // 2) はじめてで、新しい分しか取らなくても、元のテープは印でたずねてそろえる。古い分は「…」で取る
    const S2 = await dev("S2", false, "", () => { window.HAKABA_TEST = Object.assign(window.HAKABA_TEST || {}, {firstn: 0, pagen: 3}); });
    const allKM = store.filter(e => e.kind === 4160 && (e.tags || []).some(t => t[0] === "t" && t[1] === NSX) && !(e.tags || []).some(t => t[0] === "z"));
    check("元のテープが足りなければ、印でたずねる", await until(() => RELAY.reqs.some(r => r.id === "need" && Array.isArray(r.f.ids) && r.f.ids.length > 0), 15000));
    const miss = await until(() => H(S2, () => { const h = window.__recapp; return [...h.items.values()].every(it => !it.on || h.items.has(it.on) || !it.snd); }), 15000);
    check("新しい分だけ取っても、たどる元のテープはそろう（声が欠けない）", miss);
    const n0 = await H(S2, () => window.__recapp.items.size);
    check("この端末の分を出しきったら、一覧の終わりに「…」（中継からさかのぼる）", await until(() => H(S2, () => { window.__recapp.draw(); return !!document.querySelector('#list [data-act="older"]'); }), 10000));
    let grew = false; for (let k = 0; k < 12 && !grew; k++) { await S2.click('#list [data-act="older"]'); grew = await until(() => H(S2, n => window.__recapp.items.size > n, n0), 5000); }   // 1ページ（試験では3本）が、もう持っているテープや消されたテープだけのこともある
    check("「…」で古いテープを取ってくる", grew);
    // 3) いたずら：未来の時刻・にせの署名・大量のにせ記録
    const sk = Sig.newKey(), good = await Sig.signEvent({kind: 4160, created_at: nowS() + 7200, tags: [["t", NSX]], content: JSON.stringify({v: 6, w: "みらい"})}, sk);
    const forged = {...(await Sig.signEvent({kind: 4160, created_at: nowS() - 50, tags: [["t", NSX]], content: JSON.stringify({v: 6, w: "ほんもの"})}, sk)), content: JSON.stringify({v: 6, w: "すりかえ"})};
    const flood = []; for (let i = 0; i < 1500; i++) { const e = await Sig.signEvent({kind: 4160, created_at: nowS() - 60 - i, tags: [["t", NSX]], content: JSON.stringify({v: 6, w: "x" + i})}, sk); flood.push({...e, sig: e.sig.slice(0, 120) + "00000000"}); }
    store.push(good, forged, ...flood);
    const S3 = await dev("S3", false, "", () => { window.__long = 0; try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long = Math.max(window.__long, e.duration); }).observe({type: "longtask", buffered: true}); } catch (e) {} });
    const bad = new Set([good.id, forged.id, ...flood.map(e => e.id)]);
    await sleep(3000); const slow = Math.round(await H(S3, () => window.__long));
    check("未来の時刻の記録・すりかえた記録・にせの署名1500件は、ひとつも出さない", await H(S3, ids => ![...window.__recapp.items.keys()].some(k => ids.includes(k)), [...bad]));
    check("にせの記録がたくさん届いても、画面は止まらない（一度に止まるのは0.2秒未満）", slow < 200, "いちばん長く止まったのは " + slow + "ms");
    check("未来の時刻にだまされず、手元の新しさを先へずらさない", await H(S3, t => !(window.__recapp.SYNC[4160] > t), nowS() + 1));
    for (let i = store.length - 1; i >= 0; i--) if (bad.has(store[i].id)) store.splice(i, 1);
    // 4) 端末にたまる記録の整理：多すぎたら古い他人の分だけ手放し、たどる元のテープは残す
    const S4 = await dev("S4", false, "", () => { window.HAKABA_TEST = Object.assign(window.HAKABA_TEST || {}, {prunen: 5, keepn: 2}); });
    await sleep(2500); const before = await H(S4, () => window.__recapp.cached());
    await S4.reload(); await S4.waitForFunction(() => window.__recapp && window.__recapp.net.up === 3); await sleep(300);
    const after = await H(S4, () => window.__recapp.cached()), byId = new Map(store.map(e => [e.id, e]));
    const kmAfter = after.filter(id => (byId.get(id) || {}).kind === 4160);
    const chainOk = kmAfter.every(id => { const e = byId.get(id); let o = {}; try { o = JSON.parse(e.content); } catch (x) {} return !o.on || o.flat || !byId.has(o.on) || after.includes(o.on); });
    check("記録が多すぎたら、古い他人のテープを手元から手放す（鍵・名前・つながり・消しては残す）", after.length < before.length && [14160, 4162, 5].every(k => before.filter(id => (byId.get(id) || {}).kind === k).every(id => after.includes(id))), before.length + " → " + after.length);
    check("手放しても、残したテープの元のテープは残す（声をたどれる）", chainOk);
    for (const p of [S1, S2, S3, S4]) await p.context().close();
  }
  // 荒らし・見回り：通報（二度押し・この端末ではかくす・通報がたまるとたたむ）・この人をかくす（手元だけ）・運営が外す・入口
  { const Apk = await H(A, () => window.__recapp.ME), Bpk = await H(B, () => window.__recapp.ME);
    const cfg = o => `window.HAKABA_TEST = Object.assign(window.HAKABA_TEST || {}, ${JSON.stringify(o)});`;
    const isHid = (p, id) => H(p, id => { window.__recapp.draw(); const r = document.querySelector(`#list [data-open="${id}"]`); return r ? r.classList.contains("hid") : null; }, id);
    const inList = (p, id) => H(p, id => { window.__recapp.draw(); return !!document.querySelector(`#list [data-open="${id}"]`); }, id);
    const kx = () => store.filter(e => e.kind === 1984);
    await H(B, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1}); while (await B.isVisible("#sheet")) await B.click('[data-act="close"]'); await B.click('[data-act="new"]'); await recFor(B, 1200); const tB = await send(B);
    const F = await dev("F", false, "", cfg({repn: 2, repage: 0})), Fpk = await H(F, () => window.__recapp.ME);
    const G = await dev("G", false, "", cfg({repn: 2, repage: 0, mods: [Apk]}));
    await until(() => H(F, id => window.__recapp.items.has(id), v1)); await row(F, v1);
    check("上の帯は ･･･ ひとつ（旗・目・ごみ箱のボタンはない）。･･･ に、かくすと通報", await H(F, () => !document.querySelector('#sheet .bar > [data-act="flag"], #sheet .bar > [data-act="hide"], #sheet .bar > [data-act="del"]') && !!document.querySelector('#sheet .bar [data-act="dots"]')) && await (async () => { await F.click('#sheet .bar [data-act="dots"]'); if (process.env.MENUSHOT) await F.screenshot({path: "/tmp/mn_tape.png"}); return H(F, () => /このテープをかくす/.test(document.getElementById("menu").textContent) && /このテープを通報する/.test(document.getElementById("menu").textContent)); })());
    const k0 = kx().length; await pick(F, "flag"); await sleep(400); if (process.env.MODSHOT) await F.screenshot({path: "/tmp/md_flag.png"});
    check("通報：1回押しただけでは出さない（もう一度押すと、と知らせる）", kx().length === k0 && /もう一度押すと、通報します/.test(await H(F, () => document.body.innerText)));
    await pick(F, "flag"); await until(() => kx().length === k0 + 1);
    const r1 = kx().find(e => e.pubkey === Fpk);
    check("通報：もう一度押すと、中継に通報を出す（中身はテープと人の番号だけ）", !!r1 && r1.content === "" && JSON.stringify(r1.tags.map(t => t[0]).sort()) === JSON.stringify(["e", "p", "t"]) && r1.tags.some(t => t[0] === "e" && t[1] === v1) && r1.tags.some(t => t[0] === "p" && t[1] === Apk), JSON.stringify(r1 && r1.tags));
    check("通報：通報したテープは、この端末の一覧でうすくたたむ", await isHid(F, v1) === true);
    await until(() => H(G, id => window.__recapp.items.has(id) && (window.__recapp.REP.get(id) || new Set()).size >= 1, v1));
    check("通報：記録のない、できたばかりの鍵の通報は数えない（ほかの人の一覧はそのまま）", await isHid(G, v1) === false);
    await until(() => H(B, id => window.__recapp.items.has(id), v1)); await row(B, v1); await pick(B, "flag"); await pick(B, "flag");
    await until(() => H(G, id => (window.__recapp.REP.get(id) || new Set()).size >= 2, v1));
    check("通報：1人分（記録のある人）だけでは、まだたたまない", await isHid(G, v1) === false);
    await H(F, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1}); while (await F.isVisible("#sheet")) await F.click('[data-act="close"]'); await F.click('[data-act="new"]'); await recFor(F, 1200); await send(F);
    await until(() => H(G, pk => [...window.__recapp.items.values()].some(i => i.pk === pk), Fpk));
    check("通報：記録のある人2人からたまると、ほかの人の一覧でもうすくたたむ（押せば聞ける）", await until(() => isHid(G, v1)));
    // この人をかくす（手元だけ）
    const nF = store.filter(e => e.pubkey === Fpk).length;
    while (await F.isVisible("#sheet")) await F.click('[data-act="close"]'); await F.evaluate(pk => { document.body.insertAdjacentHTML("beforeend", `<button id="__w" data-act="who" data-pk="${pk}"></button>`); document.getElementById("__w").click(); document.getElementById("__w").remove(); }, Bpk);
    check("この人をかくす：その人のプロフィールの ･･･ に、かくすと通報がある", await (async () => { await F.click('#sheet .bar [data-act="dots"]'); if (process.env.MENUSHOT) await F.screenshot({path: "/tmp/mn_who.png"}); return H(F, () => !!document.querySelector('#menu [data-act="hidep"]') && !!document.querySelector('#menu [data-act="repp"]')); })());
    await pick(F, "hidep"); await sleep(300); if (process.env.MODSHOT) await F.screenshot({path: "/tmp/md_who.png"});
    await until(() => H(F, id => window.__recapp.items.has(id), tB)); const bt = [tB];
    while (await F.isVisible("#sheet")) await F.click('[data-act="close"]');
    const hb = await H(F, ids => { window.__recapp.draw(); return ids.map(id => document.querySelector(`#list [data-open="${id}"]`)).filter(Boolean).map(r => r.classList.contains("hid")); }, bt);
    if (process.env.MODSHOT) await F.screenshot({path: "/tmp/md_list.png"});
    check("この人をかくす：その人のテープは、一覧でうすくたたむ", hb.length > 0 && hb.every(Boolean), JSON.stringify(hb));
    check("この人をかくす：外には何も送らない", store.filter(e => e.pubkey === Fpk).length === nF);
    // 人を通報
    await F.evaluate(pk => { document.body.insertAdjacentHTML("beforeend", `<button id="__w" data-act="who" data-pk="${pk}"></button>`); document.getElementById("__w").click(); document.getElementById("__w").remove(); }, Bpk);
    const kp0 = kx().length; await pick(F, "repp"); await sleep(300);
    check("人を通報：1回押しただけでは出さない", kx().length === kp0 && /もう一度押すと、この人を通報します/.test(await H(F, () => document.getElementById("toast").textContent)));
    await pick(F, "repp"); await until(() => kx().length === kp0 + 1); const rp = kx().find(e => e.pubkey === Fpk && !e.tags.some(t => t[0] === "e"));
    check("人を通報：中継に出すのは、人の番号だけ（テープの番号なし）", !!rp && rp.content === "" && JSON.stringify(rp.tags.map(t => t[0]).sort()) === JSON.stringify(["p", "t"]) && rp.tags.some(t => t[0] === "p" && t[1] === Bpk), JSON.stringify(rp && rp.tags));
    check("人を通報：･･･ では「通報ずみ」になり、もう押せない", await (async () => { await F.click('#sheet .bar [data-act="dots"]'); return H(F, () => { const b = document.querySelector('#menu [data-act="repp"]'); return !!b && b.disabled && /通報ずみ/.test(b.textContent); }); })());
    await until(() => H(G, pk => (window.__recapp.REPP.get(pk) || new Set()).size >= 1, Bpk));
    check("人を通報：ほかの端末にも、人への通報として届く", await H(G, ([pk, f]) => window.__recapp.REPP.get(pk).has(f), [Bpk, Fpk]));
    // 運営が外す（運営の鍵＝A）
    const M = await dev("M", false, "", `try { localStorage.setItem("recapp-test.sk", ${JSON.stringify(JSON.stringify(A_SK))}); } catch (e) {} ` + cfg({mods: [Apk]}));
    await until(() => H(M, id => window.__recapp.items.has(id), tB));
    await until(() => inList(G, tB));
    await row(M, tB); await M.click('#sheet .bar [data-act="dots"]'); check("運営：運営の鍵では、･･･ の通報が「公開棚から外す」になる", await H(M, () => /公開棚から外す（運営）/.test(document.querySelector('#menu [data-act="flag"]').textContent)));
    await pick(M, "flag"); await until(() => store.some(e => e.kind === 34164 && e.pubkey === Apk));
    check("運営：外したテープは、ほかの人の一覧から消え、開こうとしても開かない", await until(() => H(G, id => !window.__recapp.shown(id), tB)) && !(await inList(G, tB)) && await (async () => { await H(G, id => location.hash = id, tB); await sleep(600); return await view(G) !== tB; })());
    check("運営：運営の鍵の端末には見えている（もどせる）", await inList(M, tB));
    await row(M, tB); await pick(M, "flag"); check("運営：もう一度押すと、公開棚にもどる", await until(() => inList(G, tB)));
    // 入口（pass）：運営の pass 一覧の人の公開テープだけ出す
    const Q2 = await dev("Q2", false, "", cfg({mods: [Apk], gate: "pass"}));
    await until(() => H(Q2, ([a, b]) => window.__recapp.items.has(a) && window.__recapp.items.has(b), [tB, v1]));
    check("入口（pass）：一覧にない人の公開テープは出さない・運営の鍵のテープは出す", !(await inList(Q2, tB)) && !(await H(Q2, id => window.__recapp.shown(id), tB)) && await H(Q2, id => window.__recapp.shown(id), v1));
    await H(M, pk => window.__recapp.modToggle("pass", "p", pk), Bpk);
    check("入口（pass）：運営が pass 一覧に足すと、その人の公開テープが出る", await until(() => inList(Q2, tB)));
    check("入口：切りかえを入れていない端末は、今までどおりだれのテープも出す", await inList(F, tB));
  }
  { // 途中のテープが消されても、その前の人の声は残る（消した人の声だけが抜ける）
    const sim = p => H(p, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1});
    const U1 = await dev("U1", false), U2 = await dev("U2", false), U3 = await dev("U3", false);
    await sim(U1); await U1.click('[data-act="new"]'); await recFor(U1, 900); const t1 = await send(U1);
    await until(() => H(U2, id => window.__recapp.items.has(id), t1)); await sim(U2); await row(U2, t1); await recFor(U2, 900); const t2 = await send(U2);
    await until(() => H(U3, id => window.__recapp.items.has(id), t2)); await sim(U3); await row(U3, t2); await recFor(U3, 900); const t3 = await send(U3);
    const vo = (p, id) => H(p, id => { const it = window.__recapp.items.get(id); return it ? window.__recapp.audioOf(it).map(a => a.id) : null; }, id);
    check("重ねたテープは、元の元のテープを覚えている", await H(U3, ([a, b]) => JSON.stringify(window.__recapp.items.get(b).up) === JSON.stringify([a]), [t1, t3]));
    check("消す前：3人の声がそろっている", JSON.stringify(await vo(U3, t3)) === JSON.stringify([t1, t2, t3]), JSON.stringify(await vo(U3, t3)));
    while (await U2.isVisible("#sheet")) await U2.click('[data-act="close"]'); await H(U2, id => location.hash = id, t2); await until(() => H(U2, id => document.getElementById("sheet").dataset.view === id, t2)); await pick(U2, "del"); await pick(U2, "del");
    await until(() => H(U3, id => !window.__recapp.items.has(id), t2), 20000);
    check("途中のテープが消されると、消した人の声だけが抜け、その前の人の声は残る", JSON.stringify(await vo(U3, t3)) === JSON.stringify([t1, t3]), JSON.stringify(await vo(U3, t3)));
    const U4 = await dev("U4", false); await until(() => H(U4, id => window.__recapp.items.has(id), t3), 20000);
    check("あとから開いた端末でも同じ（消した人の声だけが抜ける）", await until(async () => JSON.stringify(await vo(U4, t3)) === JSON.stringify([t1, t3]), 15000), JSON.stringify(await vo(U4, t3)));
  }
  { // テープの名前を変える：はじめのテープを作った人だけ。非公開なら名前にも鍵
    const sim = p => H(p, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1});
    const N1 = await dev("N1", false), N2 = await dev("N2", false);
    await sim(N1); await N1.click('[data-act="new"]'); await recFor(N1, 900); const t = await send(N1);
    const title = (p, id) => H(p, id => { const h = window.__recapp, it = h.items.get(id); return it ? h.titleOf(it) : null; }, id);
    await N1.click('#sheet .bar [data-act="dots"]');
    check("名前：自分のはじめのテープの ･･･ に「テープの名前を変える」", await H(N1, () => !!document.querySelector('#menu [data-act="rename"]')));
    await N1.click('#menu [data-act="rename"]'); await N1.fill("#rn", "夜の散歩"); if (process.env.RNSHOT) await N1.screenshot({path: "/tmp/rn.png"}); await N1.click('#menu [data-act="rnok"]');
    await until(() => store.some(e => e.kind === 4164 && JSON.parse(e.content).of === t));
    const kn = store.find(e => e.kind === 4164 && JSON.parse(e.content).of === t);
    check("名前：変えると、名前を変える記録を出す（テープと新しい名前だけ）", JSON.parse(kn.content).w === "夜の散歩" && kn.tags.some(x => x[0] === "e" && x[1] === t));
    check("名前：自分の画面でも、すぐ新しい名前", await until(() => H(N1, () => /夜の散歩/.test(document.querySelector("#sheet").textContent))));
    await until(() => H(N2, id => window.__recapp.items.has(id), t)); await row(N2, t);
    check("名前：ほかの人にも新しい名前で見える", await until(async () => (await title(N2, t)) === "夜の散歩", 15000) && /夜の散歩/.test(await H(N2, () => document.querySelector("#sheet").textContent)));
    await N2.click('#sheet .bar [data-act="dots"]');
    check("名前：ほかの人のテープでは、名前を変えられない", await H(N2, () => !document.querySelector('#menu [data-act="rename"]'))); await N2.click('#sheet .bar [data-act="dots"]');
    await sim(N2); await recFor(N2, 900); const t2 = await send(N2);
    check("名前：重ねたテープも、はじめのテープの新しい名前で出る", await until(async () => (await title(N2, t2)) === "夜の散歩"));
    // 非公開のテープの名前には鍵
    while (await N1.isVisible("#sheet")) await N1.click('[data-act="close"]'); await N1.click('[data-act="new"]'); await recFor(N1, 900); await N1.click('#tp [data-act="scope"][data-v="priv"]'); const tp = await send(N1);
    await N1.click('#sheet .bar [data-act="dots"]'); await N1.click('#menu [data-act="rename"]'); await N1.fill("#rn", "ないしょの曲名"); await N1.click('#menu [data-act="rnok"]');
    check("名前：非公開のテープの名前は、鍵のかかった文字だけ（名前も、どのテープかも読めない）", await until(() => store.some(e => e.kind === 4164 && e.tags.some(x => x[0] === "z"))) && store.filter(e => e.kind === 4164 && e.tags.some(x => x[0] === "z")).every(e => !/ないしょ|"of"/.test(e.content) && !e.tags.some(x => x[0] === "e")));
    await N1.reload(); await until(() => H(N1, id => !!window.__recapp && window.__recapp.items.has(id), tp), 15000);
    check("名前：非公開のテープも、開きなおしても新しい名前（自分の端末で開ける）", await until(async () => (await title(N1, tp)) === "ないしょの曲名", 15000));
  }
  { // 公開範囲をあとから変える：いまの聞こえ方を新しい範囲に写し、元は消す。ほかの人の声が入っていれば、広げられない
    const sim = p => H(p, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1});
    const V1 = await dev("V1", false), V2 = await dev("V2", false);
    const mineOf = (p, id) => H(p, id => { const h = window.__recapp, it = h.items.get(id); return it ? {room: it.room || "", self: it.room === h.SELF, t: h.titleOf(it), mixo: !!it.mixo, n: h.audioOf(it).length} : null; }, id);
    const newest = async p => H(p, () => [...window.__recapp.items.values()].filter(i => i.pk === window.__recapp.ME).sort((a, b) => b.at - a.at || 0)[0].id);
    const go = async (p, v) => { await p.click('#sheet .bar [data-act="dots"]'); await p.click('#menu [data-act="scope2"]'); await p.click(`#menu [data-act="scopeto"][data-v="${v}"]`); };
    await sim(V1); await V1.click('[data-act="new"]'); await recFor(V1, 900); const tA = await send(V1);
    await until(() => H(V2, id => window.__recapp.items.has(id), tA)); await sim(V2); await row(V2, tA); await recFor(V2, 900); const tB = await send(V2);
    await V2.click('#sheet .bar [data-act="dots"]'); await V2.click('#menu [data-act="scope2"]');
    check("範囲：自分のテープの ･･･ に「公開範囲を変える」、いまの範囲は選べない", await H(V2, () => { const b = document.querySelector('#menu [data-act="scopeto"][data-v="pub"]'); return !!b && b.disabled && !!document.querySelector('#menu [data-act="scopeto"][data-v="self"]:not([disabled])'); }));
    await V2.click('#menu [data-act="scopeto"][data-v="self"]');
    check("範囲：変える前に、写しが残ることがあると知らせる", /写しが残ることがあります/.test(await H(V2, () => document.getElementById("menu").textContent)));
    const d0 = store.filter(e => e.kind === 5).length; await V2.click('#menu [data-act="scopego"]');
    await until(() => H(V2, id => !window.__recapp.items.has(id), tB), 30000); const tB2 = await newest(V2), b2 = await mineOf(V2, tB2);
    check("範囲：いまの聞こえ方のまま「自分だけ」の新しいテープになり、元のテープは消える", !!b2 && b2.self && b2.n === 1 && store.filter(e => e.kind === 5).length > d0 && store.some(e => e.kind === 5 && e.tags.some(t => t[0] === "e" && t[1] === tB)), JSON.stringify(b2));
    check("範囲：ほかの人の声を写したテープには、その印が付く", b2 && b2.mixo);
    const n0 = await H(V2, () => window.__recapp.items.size); await go(V2, "pub"); await sleep(500);
    check("範囲：ほかの人の声が入っているテープは、今より広くできない", /今より広くはできません/.test(await H(V2, () => document.getElementById("toast").textContent)) && await H(V2, n => window.__recapp.items.size === n, n0) && await H(V2, id => window.__recapp.items.has(id), tB2));
    await row(V1, tA); await go(V1, "priv"); await V1.click('#menu [data-act="scopego"]'); await until(() => H(V1, id => !window.__recapp.items.has(id), tA), 30000); const tA2 = await newest(V1), a2 = await mineOf(V1, tA2);
    check("範囲：自分の声だけのテープは、狭くできる（非公開）", !!a2 && a2.room && !a2.self && !a2.mixo, JSON.stringify(a2));
    await go(V1, "pub"); await V1.click('#menu [data-act="scopego"]'); await until(() => H(V1, id => !window.__recapp.items.has(id), tA2), 30000); const tA3 = await newest(V1), a3 = await mineOf(V1, tA3);
    check("範囲：自分の声だけのテープは、また広くもできる（公開）", !!a3 && !a3.room, JSON.stringify(a3));
  }
  { // 録った画面で名前を決める：新しいテープは名前の欄。自分が作ったテープに重ねるときも名前を変えられる。ほかの人のテープには「ひと言」
    const sim = p => H(p, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1});
    const W1 = await dev("W1", false), W2 = await dev("W2", false);
    const title = (p, id) => H(p, id => { const h = window.__recapp, it = h.items.get(id); return it ? h.titleOf(it) : null; }, id);
    await sim(W1); await W1.click('[data-act="new"]'); await W1.click('[data-act="rec"]'); await until(() => H(W1, () => !!document.getElementById("mtr"))); await sleep(900); await W1.click('[data-act="recstop"]'); await until(() => H(W1, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    check("名前：録り終えた画面に「テープの名前」の欄（新しいテープ）", await H(W1, () => { const i = document.getElementById("dw"); return !!i && /テープの名前/.test(i.placeholder); }));
    await W1.fill("#dw", "朝の声"); const w1 = await send(W1);
    check("名前：決めた名前のテープになる", (await title(W1, w1)) === "朝の声");
    await W1.click('[data-act="rec"]'); await until(() => H(W1, () => !!document.getElementById("mtr"))); await sleep(900); await W1.click('[data-act="recstop"]'); await until(() => H(W1, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    check("名前：自分が作ったテープに重ねるときは、いまの名前が入った名前の欄", await H(W1, () => { const i = document.getElementById("dn"); return !!i && i.value === "朝の声" && !document.getElementById("dw"); }));
    await W1.fill("#dn", "朝の声（完成）"); const w2 = await send(W1);
    check("名前：重ねて送ると、はじめのテープごと新しい名前になる", await until(async () => (await title(W1, w1)) === "朝の声（完成）" && (await title(W1, w2)) === "朝の声（完成）"));
    await until(() => H(W2, id => window.__recapp.items.has(id), w2)); await sim(W2); await row(W2, w2); await W2.click('[data-act="rec"]'); await until(() => H(W2, () => !!document.getElementById("mtr"))); await sleep(900); await W2.click('[data-act="recstop"]'); await until(() => H(W2, () => !!document.querySelector('#tp [data-act="post"]')), 30000);
    check("名前：ほかの人のテープに重ねるときは、名前ではなく「ひと言」の欄", await H(W2, () => { const i = document.getElementById("dw"); return !!i && /ひと言/.test(i.placeholder) && !document.getElementById("dn"); }));
    await W2.click('#tp [data-act="retake"]');
  }
  { // 絵と説明：前のテープは分かれ道の絵（共有と別）。説明の文の記号は、ボタンと同じ絵。ご案内に、画面のボタンがそろう
    const X = await dev("X1", false); await H(X, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1}); await X.click('[data-act="new"]'); await recFor(X, 900); const x1 = await send(X); await recFor(X, 900); const x2 = await send(X);
    check("絵：前のテープのボタンは、共有のボタンと違う絵", await H(X, () => { const u = document.querySelector('.bar [data-act="up"] svg'), s = document.querySelector('.bar [data-act="share"] svg'); return !!u && !!s && u.innerHTML !== s.innerHTML && u.querySelectorAll("circle").length === 3; }));
    check("絵：画面のどこにも ⤴ の記号が残らない（送ったあとの知らせも）", await H(X, () => !/⤴/.test(document.body.innerText)));
    await X.click('.bar [data-act="close"]'); await X.click('[data-act="new"]'); await recFor(X, 900); await X.click('#tp [data-act="scope"][data-v="priv"]');
    check("絵：非公開の説明の「共有」は、共有ボタンと同じ絵", await H(X, () => { const i = [...document.querySelectorAll("#hint .ic svg")].map(x => x.innerHTML), s = document.querySelector('.bar [data-act="share"] svg').innerHTML; return i.includes(s) && !/⤴/.test(document.getElementById("hint").textContent); }));
    await X.click('#tp [data-act="retake"]'); await X.click('.bar [data-act="close"]');
    await H(X, () => document.querySelector('[data-act="info"]') && document.querySelector('[data-act="info"]').click()); await X.waitForSelector(".sh.info");
    check("ご案内：聞く・録る・送る・共有・つなぐ・前のテープ・そのほか の絵が、画面のボタンと同じ", await H(X, () => { const g = [...document.querySelectorAll(".info p > .ib svg")].map(x => x.innerHTML); return g.length === 7 && new Set(g).size === 7; }) && /名前や公開範囲を変える/.test(await H(X, () => document.querySelector(".info").textContent)) && !/よければ ✓/.test(await H(X, () => document.querySelector(".info").textContent)));
  }
  await nameFlash();
  await warmRec();
  await recSpeed();
  // 言葉：英語の端末では、主な画面に日本語が残らない（表のとおりに置きかわる）。アラビア語は右から左。どの言語でも画面のエラーなし
  { const JPX = /[\u3040-\u30ff\u3400-\u9fff]/;
    const left = p => H(p, () => { const JP = /[\u3040-\u30ff\u3400-\u9fff]/, out = []; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) if (JP.test(n.nodeValue) && n.parentElement.offsetParent !== null && !n.parentElement.closest("script,style,#toast,#list,.fc")) out.push(n.nodeValue.trim());
      for (const e of document.querySelectorAll("[aria-label],[title],[placeholder]")) for (const a of ["aria-label", "title", "placeholder"]) { const v = e.getAttribute(a); if (v && JP.test(v)) out.push(a + "=" + v); }
      return out; });
    const E = await dev("EN", true, "", () => { window.__LANG = "en"; });
    const all = []; all.push(...await left(E)); await E.click('[data-act="first"]'); all.push(...await left(E));
    await E.click('[data-act="new"]'); await sleep(300); all.push(...await left(E)); await E.click('.bar [data-act="share"]'); await sleep(200); all.push(...await left(E));
    await E.click('[data-act="close"]'); await sleep(200); await E.click('[data-act="me"]'); await sleep(300); all.push(...await left(E));
    await E.click('[data-act="close"]'); await sleep(200); await H(E, () => { location.hash = "info"; }); await sleep(400); all.push(...await left(E));
    check("英語の端末：はじめ・新しいテープ・⤴・プロフィール・ご案内に、アプリの日本語が残らない（人が書いた名前などはそのまま）", all.filter(x => x !== "テスト版").length === 0, JSON.stringify([...new Set(all)]).slice(0, 600));
    check("英語の端末：題とロゴの名前", await H(E, () => document.documentElement.lang === "en" && /Tape chat/.test(document.title)));
    for (const lg of ["zh", "hi", "es", "ar", "fr", "pt", "ru", "id"]) { const X = await dev("L" + lg, true, "", new Function(`window.__LANG = "${lg}";`));
      const r = await H(X, () => ({lang: document.documentElement.lang, dir: document.documentElement.dir, ok: !!window.I18N}));
      check(`${lg}：表を読み、画面の言葉と向きを合わせる`, r.lang === lg && r.ok && (lg === "ar" ? r.dir === "rtl" : r.dir !== "rtl"), JSON.stringify(r)); }
  }
  if (process.env.I18N_AUDIT) fs.writeFileSync(process.env.I18N_AUDIT, JSON.stringify([...MISS], null, 1));
  await b.close(); srv.close(); console.log(bad ? `NG ${bad} 件` : "すべて OK"); process.exit(bad ? 1 : 0);
})();
