// 見張り：中継・置き場・アプリのページが答えるかを確かめる（利用者の情報は使わない。たずねるのは「Tape chat のテープを1つ」だけ）
// 中継と置き場の一覧は、運用版の index.html から読む（一覧は1か所だけ）。使い方: node tools/watch.mjs [index.html]
// 2つ未満しか答えないと失敗にする（アプリは置き場と中継に2つずつ同時に置くので、2つあれば動く）
import fs from "fs";
const html = fs.readFileSync(process.argv[2] || "index.html", "utf8");
const list = name => { const m = html.match(new RegExp(`const ${name} = (\\[[^\\]]*\\])`)); if (!m) throw new Error(name + " が見つかりません"); return JSON.parse(m[1]); };
const RELAYS = process.env.RELAYS ? process.env.RELAYS.split(",") : list("RELAYS");
const STORES = process.env.STORES ? process.env.STORES.split(",") : list("STORES");
const SITE = process.env.SITE || "https://nndahedeyo.github.io/recapp/";
const WAIT = +(process.env.WAIT || 10000);
function relay(u) {
  return new Promise(res => { const t0 = Date.now(); let ws, end = false;
    const done = (ok, why) => { if (end) return; end = true; clearTimeout(to); try { ws.close(); } catch (e) {} res({u, ok, ms: Date.now() - t0, why}); };
    const to = setTimeout(() => done(false, "時間切れ"), WAIT);
    try { ws = new WebSocket(u); } catch (e) { return done(false, "つながらない"); }
    ws.onopen = () => ws.send(JSON.stringify(["REQ", "watch", {kinds: [4160], "#t": ["recapp"], limit: 1}]));
    ws.onmessage = m => { let x; try { x = JSON.parse(m.data); } catch (e) { return; } if (x[0] === "EOSE" || x[0] === "EVENT") done(true, ""); else if (x[0] === "CLOSED") done(false, String(x[2] || "閉じた")); };
    ws.onerror = () => done(false, "つながらない"); ws.onclose = () => done(false, "切れた"); });
}
async function store(u) { const t0 = Date.now();
  try { const r = await fetch(u + "/upload", {method: "HEAD", signal: AbortSignal.timeout(WAIT)}); return {u, ok: r.status < 500, ms: Date.now() - t0, why: String(r.status)}; }
  catch (e) { return {u, ok: false, ms: Date.now() - t0, why: e.name === "TimeoutError" ? "時間切れ" : "つながらない"}; } }
async function site() { const t0 = Date.now();
  try { const r = await fetch(SITE, {signal: AbortSignal.timeout(WAIT)}); const t = r.ok ? await r.text() : ""; return {u: SITE, ok: r.ok && /Tape chat/.test(t), ms: Date.now() - t0, why: String(r.status)}; }
  catch (e) { return {u: SITE, ok: false, ms: Date.now() - t0, why: "つながらない"}; } }
const [rs, ss, pg] = await Promise.all([Promise.all(RELAYS.map(relay)), Promise.all(STORES.map(store)), site()]);
const okR = rs.filter(r => r.ok).length, okS = ss.filter(r => r.ok).length, bad = okR < 2 || okS < 2 || !pg.ok;
const row = (k, r) => `| ${k} | ${r.u} | ${r.ok ? "○" : "×"} | ${r.ms} ms | ${r.why || ""} |`;
const md = [`## ${bad ? "× 足りません" : "○ 動いています"}（中継 ${okR}/${rs.length}・置き場 ${okS}/${ss.length}・ページ ${pg.ok ? "○" : "×"}）`, "", "| 種類 | 宛先 | 答え | 時間 | 中身 |", "|---|---|---|---|---|",
  ...rs.map(r => row("中継", r)), ...ss.map(r => row("置き場", r)), row("ページ", pg)].join("\n");
console.log(md); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
process.exit(bad ? 1 : 0);
