// recapp（テスト版）を、まねの中継・まねの置き場・まねの部屋（スピーカーの遅れ・部屋の響き・マイクの遅れ）で、はじめから確かめる
// 新しいトーク（声）→ 返信（文・声）→ ▶▶ 続けて聞く → いっしょに（流しながら録る）→ まとめる → 共有リンク → ♡ → 深い重なり
// 使い方: node tests/recapp.e2e.js。本物の中継・置き場には何も送らない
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
fs.writeFileSync("/tmp/hk_base.wav", wav(8, 196));
fs.writeFileSync("/tmp/hk_base.wav", wav(8, 196));
const FAIL = {on: false, after: 0};
const store = [], blobs = new Map(), gets = new Map(), swap = new Set(); let uploads = [], realSockets = 0;
const CORS = {"access-control-allow-origin": "*", "access-control-allow-methods": "PUT,GET,HEAD", "access-control-allow-headers": "*"};
async function blossom(route) {
  const q = route.request(), u = new URL(q.url()), h = q.headers();
  if (q.method() === "OPTIONS") return route.fulfill({status: 204, headers: CORS});
  if (q.method() === "PUT" && u.pathname === "/upload" && FAIL.on && FAIL.after-- <= 0) return route.fulfill({status: 500, headers: {...CORS, "x-reason": "まねの故障"}, body: ""});
  if (q.method() === "PUT" && u.pathname === "/upload") { const body = q.postDataBuffer(), x = crypto.createHash("sha256").update(body).digest("hex"); blobs.set(x, {body, type: h["content-type"]}); uploads.push({x, n: body.length, type: h["content-type"]}); return route.fulfill({status: 200, contentType: "application/json", headers: CORS, body: JSON.stringify({url: `${u.origin}/${x}`, sha256: x})}); }
  if (q.method() === "PUT") return route.fulfill({status: 200, contentType: "application/json", headers: CORS, body: "{}"});
  const x = u.pathname.slice(1, 65), b = blobs.get(x); gets.set(x, (gets.get(x) || 0) + 1);
  if (!b) return route.fulfill({status: 404, headers: CORS, body: ""});
  return route.fulfill({status: 200, headers: {...CORS, "content-type": b.type || "application/octet-stream"}, body: swap.has(x) ? Buffer.from("すりかえ") : b.body});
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
  async function dev(name, first, hash = "") {
    const c = await b.newContext({viewport: {width: 390, height: 820}, acceptDownloads: true}); await c.grantPermissions(["clipboard-read", "clipboard-write"]);
    await c.routeWebSocket(/.*/, relay); await c.route(/^https:\/\/blossom\.(primal\.net|nostr\.build)\//, blossom);
    await c.route(/^https?:\/\/(?!127\.0\.0\.1|blossom\.)/, r => { outside.push(name + " " + r.request().url()); r.fulfill({status: 404, body: ""}); });
    await c.addInitScript(SIM); await c.addInitScript(MEAS); if (!first) await c.addInitScript(() => { try { localStorage.setItem("recapp-test.seen", "1"); } catch (e) {} });
    const p = await c.newPage(); p.on("pageerror", e => errs.push(name + ": " + e.message)); await p.goto(U + hash); await p.waitForFunction(() => window.__recapp && window.__recapp.net.up === 3); return p;
  }
  const H = (p, f, a) => p.evaluate(f, a);
  const row = async (p, id) => { while (await p.isVisible("#sheet")) await p.click('[data-act="close"]'); await H(p, () => window.__recapp.draw()); await p.click(`#list [data-open="${id}"]`); await p.waitForSelector("#sheet:not([hidden])"); };
  const newest = p => H(p, () => [...window.__recapp.items.values()].sort((a, b) => b.at - a.at || 0).map(i => i.id));
  const A = await dev("A", true);
  check("はじめて開くと注意が出る（18歳未満・権利・消せない・公開をやめることがある）", /18歳未満/.test(await A.textContent("#sheet")) && /消せません/.test(await A.textContent("#sheet")) && /公開をやめることがあります/.test(await A.textContent("#sheet")));
  check("しくみは、チャットのことば（新しいトーク・返信・いっしょに・つなげる）で書き、録音のことば（重ねる・書き出す・トラック）を使わない", await H(A, () => { const t = document.getElementById("sheet").textContent; return /返信/.test(t) && /いっしょに/.test(t) && /つなげる/.test(t) && /長押し/.test(t) && !/重ねる|書き出|トラック|ミキサー|テープ/.test(t); }));
  await A.click('[data-act="first"]');
  check("はじめての人には、真ん中に大きなマイクと、返信・いっしょに・つなげるの絵", await H(A, () => !!document.querySelector(".hello .fab") && document.querySelectorAll(".how div").length === 3 && /声でトークをはじめる/.test(document.querySelector(".hello").textContent)));
  check("画面のどこにも、録音のことば（重ねる・書き出す・トラック・ミキサー・テープ）がない", await H(A, () => !/重ねる|書き出|トラック|ミキサー|テープ/.test(document.body.innerText + [...document.querySelectorAll("[aria-label]")].map(e => e.getAttribute("aria-label")).join(""))));
  // 1) 新しいトーク：その場で録って送る
  await H(A, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1});
  await A.click('.hello [data-act="new"]');
  check("新しいトークは、すぐ録る画面（● と ♪ ファイル）", await H(A, () => !!document.querySelector('[data-act="rec"]') && !document.querySelector('[data-act="mode"]')));
  await A.click('[data-act="rec"]'); check("録っているあいだ、時間とメーターが出る", await until(() => H(A, () => !!document.getElementById("mtr") && parseFloat(document.querySelector("#mtr i").style.width) > 0)));
  await sleep(2500); await A.click('[data-act="recstop"]'); await until(() => H(A, () => !!document.getElementById("wave")));
  check("止めると、波の形・⟦ ⟧ 切る・▶ ■ ↺ ✦ が出る（流していないので、ずらさない・静かなところの雑音を消す）", await H(A, () => !!document.getElementById("ta") && ["pdraft", "stop", "retake", "rv"].every(a => document.querySelector(`[data-act="${a}"]`)) && window.__lastTake.how === "なし" && window.__lastTake.gate >= 6));
  await A.fill("#dw", "ためしの声"); await A.click('[data-act="post"]'); await until(() => H(A, () => [...window.__recapp.items.values()].some(i => i.word === "ためしの声")));
  const v1 = await H(A, () => [...window.__recapp.items.values()].find(i => i.word === "ためしの声").id);
  check("送ると、そのトークが開き、下にいちばん大きく「声で返信」、文は ⌨ を押したときだけ。「いっしょに」「つなげる」もある", await H(A, v => document.getElementById("sheet").dataset.view === v && !!document.querySelector('#cmp .micbig[data-act="voice"]') && !document.getElementById("cw") && !!document.querySelector('#cmp [data-act="kbd"]') && !!document.querySelector('[data-act="dub"]') && !!document.querySelector('[data-act="make"]'), v1) && uploads[0].type === "audio/webm");
  await A.click('[data-act="close"]');
  // 2) 曲のトーク（ファイル）
  await A.click('body > .fab'); await A.setInputFiles("#fa", "/tmp/hk_base.wav"); await until(() => H(A, () => /♪ 0:08/.test(document.getElementById("rec").textContent)));
  await A.fill("#dw", "ためしの曲"); await A.click('[data-act="post"]'); await until(() => H(A, () => [...window.__recapp.items.values()].some(i => i.word === "ためしの曲")));
  const a1 = await H(A, () => [...window.__recapp.items.values()].find(i => i.word === "ためしの曲").id);
  await A.click('[data-act="share"]'); const link = await A.evaluate(() => navigator.clipboard.readText());
  check("⤴ 共有で、そのトークへのリンクが写る", link.endsWith("#" + a1), link);
  // 3) 別の人が共有リンクで開き、チャットのように返信する
  const B = await dev("B", false, "#" + a1);
  check("共有リンクを開くと、そのトークが開く", await until(() => H(B, id => document.getElementById("sheet").dataset.view === id, a1)));
  check("メッセージ欄は、声と文だけ（写真・動画のボタンはない）", await H(B, () => !!document.querySelector('#cmp [data-act="voice"]') && !document.getElementById("cp") && !document.getElementById("cv")));
  // 長押しで説明
  const bb = await B.$('#cmp [data-act="voice"]'); const bx = await bb.boundingBox(); await B.mouse.move(bx.x + 20, bx.y + 10); await B.mouse.down(); await sleep(700);
  check("長押しすると、そのボタンの短い説明が出る", /声で返信：押すと、すぐ録れます/.test(await H(B, () => (document.querySelector(".tip") || {}).textContent || "")));
  await B.mouse.up(); await sleep(200);
  check("長押しのあとは、押したことにならない（録る画面は開かない）", await H(B, () => !document.getElementById("rec")));
  await B.click('[data-act="kbd"]'); await B.fill("#cw", "いい曲。2番も聞きたい"); await B.click('[data-act="reply"]');
  check("文で返信すると、トークの下に吹き出しで並ぶ", await until(() => H(B, a => { const r = window.__recapp.repliesOf(a); return r.length === 1 && r[0].t === "txt" && /2番も聞きたい/.test(document.querySelector(".thread").textContent); }, a1)));
  await H(B, () => window.__simCfg = {spk: .02, mic: .01, bleed: 0, solo: 1});
  await B.click('[data-act="kbdoff"]'); await B.click('[data-act="voice"]'); check("声で返信するときは、前の声を流さずに録る", await H(B, () => !document.getElementById("bal")));
  await B.click('[data-act="rec"]'); await sleep(2500); await B.click('[data-act="recstop"]'); await until(() => H(B, () => !!document.getElementById("wave")));
  await B.click('[data-act="post"]');
  check("声で返信すると、トークにもどり、吹き出しが2つ", await until(() => H(B, a => document.getElementById("sheet").dataset.view === a && document.querySelectorAll(".thread .bub").length === 2, a1)));
  check("返信は一覧には並ばない（トークの中で見る）", await H(B, () => { window.__recapp.draw(); return document.querySelectorAll("#list .row").length === 2; }));
  await B.click('[data-act="seq"]');
  check("▶▶ で、トークのあとに返信の声が続いて鳴る（ラジオのリレー）", await until(() => H(B, () => window.__lastPlay && window.__lastPlay.n === 2 && window.__lastPlay.offs[1] >= 8000)));
  // 4) いっしょに（流しながら録る、スピーカーで）
  await B.click('[data-act="dub"]'); await B.$eval("#bal", el => { el.value = 70; el.dispatchEvent(new Event("input", {bubbles: true})); });
  await H(B, () => { window.__simCfg = {spk: .03, mic: .015, bleed: .4}; window.__lastPlay = null; });
  await B.click('[data-act="rec"]'); await until(() => H(B, () => !!window.__lastPlay)); await sleep(6000); await B.click('[data-act="recstop"]');
  await until(() => H(B, () => !!document.getElementById("wave")));
  const r = await H(B, () => { const d = window.__recapp.draft().snd, T = window.__lastTake; return {how: T.how, on: __onset(d.pcm, d.sr), cut: __db(T.raw, d.sr, 2.0, 3.0) - __db(d.pcm, d.sr, 2.0, 3.0)}; });
  check("いっしょに録ると、ずれを自動で合わせ（1ms 以内）、流れた声を自動で差し引く（前の声を6割にしたとき 10dB 以上）", r.how === "聞こえた音" && Math.abs(r.on - .25) <= .001 && r.cut >= 10, JSON.stringify(r));
  await B.fill("#dw", "ハモってみた"); await B.click('[data-act="post"]');
  await until(() => H(B, () => [...window.__recapp.items.values()].some(i => i.word === "ハモってみた")));
  const lb = await H(B, () => [...window.__recapp.items.values()].find(i => i.word === "ハモってみた").id);
  check("いっしょに録ったものは、新しいトークとして開き、聞くと前の声と自分の声がいっしょに鳴る", await H(B, ([l, a]) => { const h = window.__recapp, it = h.items.get(l); return it.rel === "dub" && it.on === a && it.pg === .6 && document.getElementById("sheet").dataset.view === l && h.audioOf(it).length === 2; }, [lb, a1]));
  check("トークの画面・録る画面にも、録音のことば（重ねる・書き出す・トラック・ミキサー・テープ・重なり）がない", await H(B, () => !/重ね|書き出|トラック|ミキサー|テープ/.test(document.body.innerText + [...document.querySelectorAll("[aria-label]")].map(e => e.getAttribute("aria-label")).join(""))));
  // 5) つなげる
  const C = await dev("C"); await until(() => H(C, l => window.__recapp.items.has(l), lb)); await H(C, a => location.hash = a, a1); await until(() => H(C, a => document.getElementById("sheet").dataset.view === a, a1));
  await C.click('[data-act="make"]');
  check("つなげるを押すと、このトークとつながった声が並び、このトークには 1 が入っている", await H(C, a => { const b = document.querySelector(`[data-act="pick"][data-id="${a}"]`); return document.querySelectorAll(".mk").length === 4 && b.getAttribute("aria-pressed") === "true" && b.textContent.trim() === "1"; }, a1));
  const vr = await H(C, a => window.__recapp.repliesOf(a).find(r => r.t === "snd").id, a1);
  await C.click(`[data-act="pick"][data-id="${vr}"]`); await C.click(`[data-act="pick"][data-id="${lb}"]`);
  check("押した順に 2・3 と番号がつく", await H(C, ([v, l]) => document.querySelector(`[data-act="pick"][data-id="${v}"]`).textContent.trim() === "2" && document.querySelector(`[data-act="pick"][data-id="${l}"]`).textContent.trim() === "3", [vr, lb]));
  await C.$eval(`[data-vol="${lb}"]`, el => { el.value = 50; el.dispatchEvent(new Event("input", {bubbles: true})); });
  await C.fill("#dw", "みんなの声をつなげた"); await C.click('[data-act="mkpost"]');
  await until(() => H(C, () => [...window.__recapp.items.values()].some(i => i.rel === "mk")), 30000);
  const mk = await H(C, () => [...window.__recapp.items.values()].find(i => i.rel === "mk").id), bo = await H(C, () => window.__lastBounce);
  check("つなげると、選んだ順に声を並べ（曲 8秒 → 0.3秒あけて声 → 0.3秒あけていっしょの声）、自動で1本にして大きさをそろえ（-14 LUFS・山 -1dB）、元の声が記録に残る", JSON.stringify(await H(C, () => window.__lastMake)) === JSON.stringify([0, 8300, 8300 + Math.round((r.vd || 0))]) || (await H(C, () => { const m = window.__lastMake; return m.length === 3 && m[0] === 0 && m[1] === 8300 && m[2] > 8300; })) && await H(C, ([m, a, l, v]) => { const it = window.__recapp.items.get(m); return it.t === "snd" && JSON.stringify(it.from.slice().sort()) === JSON.stringify([a, l, v].sort()) && it.mix.get(l) === .5 && document.getElementById("sheet").dataset.view === m; }, [mk, a1, lb, vr]) && Math.abs(bo.L1 + 14) <= 1 && bo.peak <= .892, JSON.stringify(bo));
  await C.click('[data-act="kbd"]'); await C.fill("#cw", "これ好き"); await C.click('[data-act="reply"]');
  check("つなげたトークにも、また返信できる", await until(() => H(C, m => window.__recapp.repliesOf(m).length === 1, mk)));
  await H(A, m => location.hash = m, mk); await until(() => H(A, m => document.getElementById("sheet").dataset.view === m, mk)); await A.click('[data-act="heart"]');
  check("♡ は1人1回", await until(() => A.isDisabled('[data-act="heart"]')));
  // 6) 保存（この端末に・外には送らない）
  const n0 = uploads.length; const [dl] = await Promise.all([A.waitForEvent("download", {timeout: 20000}), A.click('[data-act="save"]')]);
  check("保存で、いま聞いている声をこの端末に保存する（置き場には送らない）", /recapp-.*\.webm$/.test(dl.suggestedFilename()) && uploads.length === n0);
  // 7) 深い重なり：前の声が8本あると、裏で1本にしてからいっしょに録る
  const xs = []; for (let i = 0; i < 9; i++) { const body = wav(2, 150 + i * 20), x = crypto.createHash("sha256").update(body).digest("hex"); blobs.set(x, {body, type: "audio/wav"}); xs.push(x); }
  const deep = await H(A, async ({xs, a}) => { let on = a, at = window.__recapp.items.get(a).at; for (const x of xs) { const ev = await Sig.signEvent({kind: 4160, created_at: ++at, tags: [["t", "recapp-test"], ["e", on]], content: JSON.stringify({v: 5, t: "snd", rel: "dub", word: "", on, snd: {u: "https://blossom.primal.net/" + x, x, m: ["https://blossom.primal.net"], d: 2}})}, Sig.newKey()); await window.__take(ev); on = ev.id; } window.__recapp.draw(); return on; }, {xs, a: a1});
  await H(A, d => location.hash = d, deep); await until(() => H(A, d => document.getElementById("sheet").dataset.view === d, deep));
  await A.click('[data-act="dub"]'); await A.setInputFiles("#fa", "/tmp/hk_base.wav"); await until(() => H(A, () => /♪ 0:08/.test(document.getElementById("rec").textContent)));
  await A.click('[data-act="post"]'); await until(() => H(A, d => window.__recapp.dubsOf(d).length === 1, deep), 30000);
  const fl = await H(A, d => { const h = window.__recapp, k = h.dubsOf(d)[0]; return {flat: !!k.flat, n: h.audioOf(k).length}; }, deep);
  check("前の声が8本以上なら、裏で1本にしてから録る（聞くときは2本だけ取る）", fl.flat && fl.n === 2, JSON.stringify(fl));
  // 8) すり替え・にせの記録・前の日付・写真の記録は入れない
  const E = await dev("E"); await until(() => H(E, l => window.__recapp.items.has(l), lb));
  swap.add(await H(E, a => window.__recapp.items.get(a).snd.x, a1)); await H(E, l => location.hash = l, lb); await until(() => H(E, l => document.getElementById("sheet").dataset.view === l, lb)); await E.click('[data-act="play"]');
  check("すり替えられた声は流さない（ほかの声は流す）", await until(() => H(E, () => window.__lastPlay && window.__lastPlay.n === 1)));
  check("書きかえた記録は入れない", await H(E, async () => { const ev = await Sig.signEvent({kind: 4160, created_at: Math.floor(Date.now() / 1000), tags: [["t", "recapp-test"]], content: JSON.stringify({v: 5, t: "txt", word: "にせもの"})}, Sig.newKey()); ev.content = JSON.stringify({v: 5, t: "txt", word: "書きかえた"}); return window.__take(ev); }) === false);
  check("返信した先より前の日付のものは、つながりとみなさない", await H(E, async a => { const ev = await Sig.signEvent({kind: 4160, created_at: 1000, tags: [["t", "recapp-test"], ["e", a]], content: JSON.stringify({v: 5, t: "txt", rel: "re", word: "前の日付", on: a})}, Sig.newKey()); await window.__take(ev); return !window.__recapp.repliesOf(a).some(k => k.word === "前の日付"); }, a1));
  check("声のアプリなので、写真や動画の記録は入れない", await H(E, async () => { const ev = await Sig.signEvent({kind: 4160, created_at: Math.floor(Date.now() / 1000), tags: [["t", "recapp-test"]], content: JSON.stringify({v: 5, t: "pic", word: "写真", pic: {u: "https://blossom.primal.net/" + "a".repeat(64), x: "a".repeat(64)}})}, Sig.newKey()); return window.__take(ev); }) === false);
  // 9) 試しのトーク（前の版で押した人でも入る・止まったら続きから）
  const F = await dev("F"); await H(F, () => { localStorage.setItem("recapp-test.seeded", "1"); localStorage.setItem("recapp-test.seed2", "1"); localStorage.setItem("recapp-test.seedp", "[\"x\",\"y\"]"); });
  const nf = await H(F, () => window.__recapp.items.size);
  FAIL.on = true; FAIL.after = 4; await F.click('[data-act="seed"]');
  check("置き場に置けなくなったら、途中で止まり、どこで止まったかを出す", await until(() => H(F, () => /途中で止まりました：置き場に置けませんでした（blossom\.primal\.net 500・blossom\.nostr\.build 500）/.test(document.getElementById("toast").textContent)), 20000), await F.textContent("#toast"));
  FAIL.on = false; await F.click('[data-act="seed"]');
  check("もう一度押すと続きから入れ、二重に入れない（曲・いっしょに・返信・ラジオのリレー・つなげたもの）", await until(() => H(F, n => { const h = window.__recapp, its = [...h.items.values()]; const r0 = its.find(x => x.word === "深夜ラジオ（声で続きを返信してね）"), m = its.find(x => x.rel === "mk" && x.word === "夏の曲のあとに、ラジオの声"); return h.items.size === n + 11 && r0 && h.repliesOf(r0.id).length === 3 && m && h.srcsOf(m).length === 2; }, nf), 25000));
  check("置き場のほかに、外のサイトには何も読み込まない", outside.length === 0, outside.slice(0, 3).join(" "));
  check("記録は、このアプリの目印のついたものだけ", store.every(e => (e.tags || []).some(t => t[0] === "t" && t[1] === "recapp-test")));
  check("本物の中継へは0本", realSockets === 0);
  check("画面のエラーがない", errs.length === 0, errs.join(" / "));
  await b.close(); srv.close(); console.log(bad ? `NG ${bad} 件` : "すべて OK"); process.exit(bad ? 1 : 0);
})();
