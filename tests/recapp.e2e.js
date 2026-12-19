// recapp を、まねの中継・まねの置き場・まねの部屋（スピーカーの遅れ・部屋の響き・マイクの遅れ）で、はじめから確かめる
// 録る → 重ねる（流しながら録る：始まりを合わせる・流した音を差し引く・雑音を消す）→ ミキサー → 書き出す → また重ねる → ◎ ほかの音 → ♡
// 使い方: node tests/recapp.e2e.js（テスト版）。本物の中継・置き場には何も送らない
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const {chromium} = require("playwright");
const ROOT = path.resolve(__dirname, "..");
let bad = 0; const check = (l, c, x) => { if (!c) bad++; console.log((c ? "OK  " : "NG  ") + l + (x != null && x !== "" ? "（" + x + "）" : "")); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch (e) {} await sleep(100); } return false; }
// 試しの音：和音とハイハット（いろいろな高さを含む、ふつうの曲に近い音）
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
function wav(sec, f0) { const sr = 48000, n = sr * sec, b = Buffer.alloc(44 + n * 2); b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  const notes = [0, 3, 7, 5, 8, 2, 10, 4].map(k => f0 * 2 ** (k / 12));
  for (let i = 0; i < n; i++) { const t = i / sr, j = Math.floor(t * 2) % notes.length, f = notes[j]; let v = 0; for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * f * h * t) / h + Math.sin(2 * Math.PI * f * 1.5 * h * t) / (2 * h); v *= .12; const ph = (t * 4) % 1; if (ph < .04) v += (rnd() * 2 - 1) * .25 * (1 - ph / .04); b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + i * 2); }
  return b; }
fs.writeFileSync("/tmp/rc_base.wav", wav(8, 196));
const store = [], blobs = new Map(), gets = new Map(); let uploads = [], realSockets = 0;
const CORS = {"access-control-allow-origin": "*", "access-control-allow-methods": "PUT,GET,HEAD", "access-control-allow-headers": "*"};
async function blossom(route) {
  const q = route.request(), u = new URL(q.url()), h = q.headers();
  if (q.method() === "OPTIONS") return route.fulfill({status: 204, headers: CORS});
  if (q.method() === "PUT" && u.pathname === "/upload") { const body = q.postDataBuffer(), x = crypto.createHash("sha256").update(body).digest("hex"); blobs.set(x, {body, type: h["content-type"]}); uploads.push({x, n: body.length, type: h["content-type"]}); return route.fulfill({status: 200, contentType: "application/json", headers: CORS, body: JSON.stringify({url: `${u.origin}/${x}`, sha256: x})}); }
  if (q.method() === "PUT") return route.fulfill({status: 200, contentType: "application/json", headers: CORS, body: "{}"});
  const x = u.pathname.slice(1, 65), b = blobs.get(x); gets.set(x, (gets.get(x) || 0) + 1);
  if (!b) return route.fulfill({status: 404, headers: CORS, body: ""});
  return route.fulfill({status: 200, headers: {...CORS, "content-type": b.type || "application/octet-stream"}, body: b.body});
}
const subs = new Set();
function relay(ws) {
  if (!/^wss:\/\/(relay\.damus\.io|nos\.lol|relay\.primal\.net)\/?$/.test(ws.url())) realSockets++;
  ws.onMessage(m => { const d = JSON.parse(m);
    if (d[0] === "REQ") { for (const e of store) ws.send(JSON.stringify(["EVENT", d[1], e])); ws.send(JSON.stringify(["EOSE", d[1]])); subs.add({ws, id: d[1]}); }
    if (d[0] === "EVENT") { const e = d[1]; if (!store.some(x => x.id === e.id)) { store.push(e); for (const s of subs) try { s.ws.send(JSON.stringify(["EVENT", s.id, e])); } catch (x) {} } ws.send(JSON.stringify(["OK", e.id, true, ""])); } });
}
// まねの部屋：流した音（スピーカーの遅れ → 部屋の響き → 小さく）と、弾く人の音（聞こえた時刻に合わせて弾く）が、マイクの遅れのあとで入る
const SIM = () => {
  window.__T = 1;
  const C0 = AudioNode.prototype.connect, S0 = AudioBufferSourceNode.prototype.start;
  AudioNode.prototype.connect = function (d, ...a) { const r = C0.call(this, d, ...a); if (d instanceof AudioDestinationNode && this.context.__tap) C0.call(this, this.context.__tap); return r; };
  AudioBufferSourceNode.prototype.start = function (w, ...a) { const c = this.context; if (c.__perf) { const f = c.__perf; c.__perf = null; f(w || c.currentTime); } return S0.call(this, w, ...a); };
  let s = 11; const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648 * 2 - 1;
  navigator.mediaDevices.getUserMedia = async () => {
    const c = window.__recapp.ac(), k = window.__simCfg, sr = c.sampleRate;
    const tap = c.__tap = c.createGain(), spk = c.createDelay(1), room = c.createConvolver(), bg = c.createGain(), mix = c.createGain(), mic = c.createDelay(1), out = c.createMediaStreamDestination();
    spk.delayTime.value = k.spk; mic.delayTime.value = k.mic; bg.gain.value = k.bleed; room.normalize = false;
    const ir = c.createBuffer(1, Math.round(.15 * sr), sr), d = ir.getChannelData(0); d[0] = 1; d[Math.round(.003 * sr)] = .5; d[Math.round(.007 * sr)] = -.3; d[Math.round(.012 * sr)] = .25; for (let i = Math.round(.015 * sr); i < d.length; i++) d[i] += r() * .05 * Math.exp(-i / (.04 * sr)); room.buffer = ir;
    C0.call(tap, spk); C0.call(spk, room); C0.call(room, bg); C0.call(bg, mix); C0.call(mix, mic); C0.call(mic, out);
    const nz = c.createBuffer(1, sr, sr), nd = nz.getChannelData(0); for (let i = 0; i < sr; i++) nd[i] = r() * .002; const ns = c.createBufferSource(); ns.buffer = nz; ns.loop = true; C0.call(ns, mix); S0.call(ns);
    c.__perf = w => { const pb = c.createBuffer(1, Math.round(6 * sr), sr), pd = pb.getChannelData(0); for (const t of [.25, .75, 1.25, 1.75, 3.25, 3.75, 4.25, 4.75]) for (let i = 0; i < .03 * sr; i++) pd[Math.round(t * sr) + i] = r() * .5; const p = c.createBufferSource(); p.buffer = pb; C0.call(p, mix); S0.call(p, w + k.spk + (k.late || 0)); };
    if (k.solo) c.__perf(c.currentTime + .3);
    return out.stream;
  };
};
// 録った音の中で、弾く人の最初の音がどこにあるか（秒）と、ある区間の大きさ（dB）
const MEAS = () => { window.__onset = (x, sr, from = .15) => { for (let i = Math.round(from * sr); i < x.length; i++) if (Math.abs(x[i]) > .2) return i / sr; return -1; };
  window.__db = (x, sr, a, b) => { let e = 0; for (let i = Math.round(a * sr); i < Math.round(b * sr); i++) e += x[i] * x[i]; return 10 * Math.log10(e / ((b - a) * sr) + 1e-20); }; };
(async () => {
  const srv = http.createServer((q, r) => { const f = path.join(ROOT, q.url.split("?")[0].replace(/\/$/, "/index.html")); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, {"content-type": f.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8"}); r.end(fs.readFileSync(f)); }).listen(0);
  const U = "http://127.0.0.1:" + srv.address().port + "/test/";
  const b = await chromium.launch({args: ["--autoplay-policy=no-user-gesture-required"]}), errs = [], outside = [];
  async function dev(name, first) {
    const c = await b.newContext({viewport: {width: 390, height: 820}}); await c.routeWebSocket(/.*/, relay);
    await c.route(/^https:\/\/blossom\.(primal\.net|nostr\.build)\//, blossom);
    await c.route(/^https?:\/\/(?!127\.0\.0\.1|blossom\.)/, r => { outside.push(name + " " + r.request().url()); r.fulfill({status: 404, body: ""}); });
    await c.addInitScript(SIM); await c.addInitScript(MEAS);
    const p = await c.newPage(); p.on("pageerror", e => errs.push(name + ": " + e.message)); await p.goto(U); await p.waitForFunction(() => window.__recapp && window.__recapp.net.up === 3);
    if (!first && await p.isVisible('[data-act="first"]')) await p.click('[data-act="first"]'); return p;
  }
  const idOf = (p, w) => p.evaluate(w => { for (const it of window.__recapp.items.values()) if (it.word === w) return it.id; return null; }, w);
  const open = async (p, id) => { if (await p.isVisible("#sheet")) await p.click('[data-act="close"]'); await p.evaluate(() => window.__recapp.draw()); await p.click(`#list [data-open="${id}"]`); await p.waitForSelector("#sheet:not([hidden])"); };
  const A = await dev("A", true);
  check("はじめて開くと注意が出る（18歳未満・権利・消せない・公開をやめることがある）", /18歳未満/.test(await A.textContent("#sheet")) && /消せません/.test(await A.textContent("#sheet")) && /公開をやめることがあります/.test(await A.textContent("#sheet")));
  await A.click('[data-act="first"]');
  // 1) ● 録る：その場で録って置く（何も流していないので、ずらさない）
  await A.evaluate(() => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1});
  await A.click('[data-act="bury"]'); await A.click('[data-act="recform"]'); await sleep(2500); await A.click('#fsw [data-act="recstop"]');
  await until(() => A.evaluate(() => /♪ 0:0/.test(document.getElementById("fsw").textContent)));
  check("● 録るで、その場で録れる（流していないので、ずらさない・静かなところの雑音を消す）", await A.evaluate(() => window.__lastTake.how === "なし" && window.__lastTake.L === 0 && window.__lastTake.gate >= 6), JSON.stringify(await A.evaluate(() => ({how: window.__lastTake.how, gate: window.__lastTake.gate}))));
  await A.click('[data-act="save"]'); check("名前がないと置けない", /名前をつけてください/.test(await A.textContent("#toast")));
  await A.fill("#fw", "ためしの声"); await A.click('[data-act="save"]'); await A.waitForSelector("#sheet", {state: "hidden"});
  const v1 = await idOf(A, "ためしの声");
  check("置くと、一覧に並ぶ（音は Opus で置き場に、記録には指紋）", !!v1 && uploads.length === 1 && uploads[0].type === "audio/webm" && await A.evaluate(id => /^[0-9a-f]{64}$/.test(window.__recapp.items.get(id).snd.x), v1));
  // 2) 音のファイルを置く（土台）
  await A.click('[data-act="bury"]'); await A.setInputFiles("#fa", "/tmp/rc_base.wav"); await until(() => A.evaluate(() => /♪ 0:08/.test(document.getElementById("fsw").textContent)));
  await A.fill("#fw", "ためしの曲"); await A.click('[data-act="save"]'); await A.waitForSelector("#sheet", {state: "hidden"});
  const a1 = await idOf(A, "ためしの曲");
  // 3) 別の人が、流しながら重ねて録る（スピーカーで）
  const B = await dev("B"); await until(() => B.evaluate(id => window.__recapp.items.has(id), a1)); await open(B, a1);
  await B.evaluate(() => window.__simCfg = {spk: .03, mic: .015, bleed: .4});
  await B.click('[data-act="rec"]'); await until(() => B.evaluate(() => !!window.__lastPlay)); await sleep(6000); await B.click('[data-act="recstop"]');
  await until(() => B.evaluate(() => { const d = window.__recapp.draft().snd; return !!(d && d.pcm); }));
  const r = await B.evaluate(() => { const d = window.__recapp.draft().snd, T = window.__lastTake; return {how: T.how, on: __onset(d.pcm, d.sr), cut: __db(T.raw, d.sr, 2.0, 3.0) - __db(d.pcm, d.sr, 2.0, 3.0)}; });
  check("止めると、波の形・⟦ ⟧ 切る・▶ ■ ↺ ✦ ‹ › が出る", await B.evaluate(() => !!document.getElementById("wave") && !!document.getElementById("ta") && !!document.getElementById("tb") && ["playdraft", "stop", "dropsnd", "rv", "nudge"].every(a => document.querySelector(`#cmp [data-act="${a}"]`))));
  await B.click('#cmp [data-act="rv"]'); check("✦ で響きを入れられる", await B.evaluate(() => window.__recapp.draft().snd.rv === true));
  await B.click('#cmp [data-act="rv"]');
  check("流しながら録ると、始まりを合わせ（1ms 以内）、流した音を差し引く（15dB 以上）", r.how === "聞こえた音" && Math.abs(r.on - .25) <= .001 && r.cut >= 15, JSON.stringify(r));
  await B.fill("#cw", "ハモりを重ねた"); await B.click('[data-act="layer"]');
  const lb = await until(() => A.evaluate(id => window.__recapp.layersOf(id).some(l => l.word === "ハモりを重ねた"), a1)) && await A.evaluate(id => window.__recapp.layersOf(id)[0].id, a1);
  check("重ねると、ほかの端末のトラックにも並ぶ", !!lb);
  await B.click('[data-act="layer"]'); check("録音もほかの音もないと、重ねられない", /● で録るか/.test(await B.textContent("#toast")));
  // 4) ミキサーと書き出す
  await open(A, a1);
  check("音のトラックは、はじめから ● で入っている", await A.evaluate(([a, l]) => [a, l].every(x => document.querySelector(`[data-act="tog"][data-id="${x}"]`).getAttribute("aria-pressed") === "true"), [a1, lb]));
  await A.click(`[data-act="fx"][data-id="${lb}"]`); await A.$eval(`[data-mx="g"][data-id="${lb}"]`, el => { el.value = 70; el.dispatchEvent(new Event("input", {bubbles: true})); }); await A.$eval(`[data-mx="p"][data-id="${lb}"]`, el => { el.value = 40; el.dispatchEvent(new Event("input", {bubbles: true})); });
  await A.click('[data-act="playsel"]');
  check("流すと、音量・左右のとおりに重なる", await until(() => A.evaluate(() => window.__lastPlay && window.__lastPlay.n === 2 && window.__lastPlay.gains.includes(.7) && window.__lastPlay.pans.includes(.4))));
  await A.click('[data-act="export"]'); await A.fill("#fw", "ためしの曲（ハモりつき）"); await A.click('[data-act="save"]'); await A.waitForSelector("#sheet", {state: "hidden", timeout: 30000});
  const m1 = await idOf(A, "ためしの曲（ハモりつき）");
  const bo = await A.evaluate(() => window.__lastBounce);
  check("書き出すと、1本の音にして大きさを -14 LUFS にそろえ、山は -1dB まで（左右つきは2本）", !!m1 && Math.abs(bo.L1 + 14) <= 1 && bo.peak <= .892 && bo.ch === 2, JSON.stringify(bo));
  check("書き出した音に、元と音量・左右が刻まれ、紋がつく", await A.evaluate(([m, a, l]) => { const it = window.__recapp.items.get(m); window.__recapp.draw(); return JSON.stringify(it.from.slice().sort()) === JSON.stringify([a, l].sort()) && it.mix.get(l)[0] === .7 && it.mix.get(l)[2] === .4 && !!document.querySelector(`#list [data-open="${m}"] .crest`); }, [m1, a1, lb]));
  // 5) 書き出した音に、また誰かが重ねる（1本だけ取るので軽い）。◎ ほかの音も重ねる
  const C = await dev("C"); await until(() => C.evaluate(id => window.__recapp.items.has(id), m1)); await open(C, m1);
  await C.click('[data-act="playsel"]');
  check("書き出した音を流すと、1本の音だけ取る", await until(() => C.evaluate(() => window.__lastPlay && window.__lastPlay.n === 1)));
  await C.click('[data-act="pickref"]'); await C.fill("#rq", "ためしの声"); await C.click(`[data-act="ref"][data-id="${v1}"]`); await C.click('[data-act="layer"]');
  check("◎ でほかの音を重ねると、置き直さずにトラックになる", await until(() => C.evaluate(([m, v]) => window.__recapp.layersOf(m).some(l => l.ref === v), [m1, v1])) && uploads.length === 4);
  await C.click('[data-act="playsel"]');
  check("流すと、書き出した音とほかの音が重なる", await until(() => C.evaluate(() => window.__lastPlay && window.__lastPlay.n === 2)));
  // 6) ♡
  await C.click('[data-act="pray"]');
  check("♡ は1人1回（押したら押せなくなる）", await until(() => C.isDisabled('[data-act="pray"]')));
  check("♡ の数が一覧に出る", await until(() => A.evaluate(id => { window.__recapp.draw(); return /♡ 1/.test(document.querySelector(`#list [data-open="${id}"]`).textContent); }, m1)));
  // リミッター：山だけを下げ、ほかは触らない
  const lm = await A.evaluate(() => { const sr = 48000, n = sr * 2, x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = .3 * Math.sin(i * .05) + (i > sr && i < sr + 200 ? 1.2 * Math.sin(i * .3) : 0); const y = Float32Array.from(x); limit([y], sr, 10 ** (-1 / 20)); let pk = 0; for (const v of y) pk = Math.max(pk, Math.abs(v)); let same = 0; for (let i = 0; i < sr * .9; i++) same = Math.max(same, Math.abs(y[i] - x[i])); return {pk, same}; });
  check("リミッターは、山を -1dB までに抑え、山のないところは変えない", lm.pk <= .8913 && lm.same < 1e-6, JSON.stringify(lm));
  // テスト版だけ：試しの音
  const D = await dev("D"); await D.evaluate(() => localStorage.setItem("recapp-test.seeded", "1"));   // 前の版で押した人でも入る
  const n0 = await D.evaluate(() => window.__recapp.items.size); await D.click('[data-act="seed"]');
  check("試しの音を入れると、曲・重ね・書き出し・ラジオのリレーが入る", await until(() => D.evaluate(n0 => { const h = window.__recapp, its = [...h.items.values()]; const r2 = its.find(x => x.word === "2番目、話しました"); return h.items.size >= n0 + 6 && !!r2 && r2.snd.o === 4000; }, n0), 25000));
  check("置き場のほかに、外のサイトには何も読み込まない", outside.length === 0, outside.slice(0, 3).join(" "));
  check("記録は、このアプリの目印のついたものだけ", store.every(e => (e.tags || []).some(t => t[0] === "t" && t[1] === "recapp-test")));
  check("本物の中継へは0本", realSockets === 0);
  check("画面のエラーがない", errs.length === 0, errs.join(" / "));
  await b.close(); srv.close(); console.log(bad ? `NG ${bad} 件` : "すべて OK"); process.exit(bad ? 1 : 0);
})();
