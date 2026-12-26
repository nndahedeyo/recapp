// Tape chat 専用の中継（relay/core.js）を手元で確かめる。しまい場所は node:sqlite（Cloudflare の SQLite と同じ形）
// 使い方: node tests/relay.unit.js
const fs = require("fs"), path = require("path"), os = require("os");
const {DatabaseSync} = require("node:sqlite");
const Sig = require("../sig.js");
const log = []; const check = (l, c) => { if (!c) process.exitCode = 1; log.push((c ? "OK  " : "NG  ") + l); };
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trelay-")), src = fs.readFileSync(path.resolve(__dirname, "..", "relay", "core.js"), "utf8");
  fs.writeFileSync(path.join(dir, "core.mjs"), src.replace(/^import Sig from .*$/m, `import {createRequire} from "module"; const Sig = createRequire(import.meta.url)(${JSON.stringify(path.resolve(__dirname, "..", "sig.js"))});`));
  const R = await import(path.join(dir, "core.mjs"));
  const db = new DatabaseSync(":memory:");
  const sql = {exec: (q, ...b) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return {toArray: () => st.all(...b)}; st.run(...b); return {toArray: () => []}; }};
  R.init(sql);
  const port = () => { const p = {got: [], a: {subs: {}}}; p.send = s => p.got.push(JSON.parse(s)); p.att = () => JSON.parse(JSON.stringify(p.a)); p.save = a => { p.a = JSON.parse(JSON.stringify(a)); }; return p; };
  const A = port(), B = port(), all = () => [A, B];
  const ska = Sig.newKey(), skb = Sig.newKey();
  const now = Math.floor(Date.now() / 1000);
  const mk = (sk, o = {}) => Sig.signEvent({kind: 4160, created_at: now - 10, tags: [["t", "recapp"]], content: "{}", ...o}, sk);
  const send = (p, m) => R.handle(sql, JSON.stringify(m), p, all, now);
  const last = p => p.got[p.got.length - 1];
  const count = () => db.prepare("SELECT COUNT(*) n FROM ev").get().n;
  const has = id => !!db.prepare("SELECT 1 FROM ev WHERE id = ?").get(id);

  await send(B, ["REQ", "s", {kinds: [4160], "#t": ["recapp"], limit: 50}]);
  check("たずねると、まだ何もないので終わりの印だけ", B.got.length === 1 && last(B)[0] === "EOSE");
  const t1 = await mk(ska); await send(A, ["EVENT", t1]);
  check("署名が正しいテープをしまう", last(A)[2] === true && count() === 1);
  check("待っている人へ、すぐに届ける", B.got.some(m => m[0] === "EVENT" && m[2].id === t1.id));
  await send(A, ["EVENT", await mk(ska, {tags: [["t", "recapp-test"]]})]);
  check("テスト版の目印もしまう", last(A)[2] === true && count() === 2);
  await send(A, ["EVENT", await mk(ska, {kind: 1})]);
  check("Tape chat でない種類はしまわない", last(A)[2] === false && /not tape chat/.test(last(A)[3]));
  await send(A, ["EVENT", await mk(ska, {tags: [["t", "other"]]})]);
  check("目印のない記録はしまわない", last(A)[2] === false);
  const bad = {...(await mk(ska, {content: "{\"orig\":1}"})), content: "書きかえ"}; await send(A, ["EVENT", bad]);
  check("中身を書きかえた記録はしまわない", last(A)[2] === false);
  await send(A, ["EVENT", await mk(ska, {created_at: now + 3600})]);
  check("先の時刻の記録はしまわない", last(A)[2] === false);
  // 差しかえる記録（プロフィール）は新しい1つだけ
  const p1 = await mk(ska, {kind: 14160, created_at: now - 100, content: "{\"n\":\"a\"}"}), p2 = await mk(ska, {kind: 14160, created_at: now - 50, content: "{\"n\":\"b\"}"});
  await send(A, ["EVENT", p1]); await send(A, ["EVENT", p2]);
  check("プロフィールを出しなおすと、前のものは消え、新しいものだけが残る", !has(p1.id) && has(p2.id));
  await send(A, ["EVENT", p1]);
  check("あとから古いプロフィールが届いても、新しいものを残す", !has(p1.id) && has(p2.id) && /newer/.test(last(A)[3]));
  // 範囲つきの差しかえ（テープの鍵の束）は d ごとに1つ
  const k1 = await mk(ska, {kind: 34163, created_at: now - 90, tags: [["t", "recapp"], ["d", "r1"]]}), k2 = await mk(ska, {kind: 34163, created_at: now - 80, tags: [["t", "recapp"], ["d", "r2"]]}), k3 = await mk(ska, {kind: 34163, created_at: now - 70, tags: [["t", "recapp"], ["d", "r1"]]});
  for (const e of [k1, k2, k3]) await send(A, ["EVENT", e]);
  check("鍵の束は、部屋（d）ごとに新しいものだけ残す", !has(k1.id) && has(k2.id) && has(k3.id));
  // 消して：本人の記録だけを消し、二度としまわない
  const del = await mk(ska, {kind: 5, created_at: now - 5, tags: [["t", "recapp"], ["e", t1.id], ["k", "4160"]]});
  await send(A, ["EVENT", del]);
  check("「消して」で、本人のテープを消す", !has(t1.id) && last(A)[2] === true);
  await send(A, ["EVENT", t1]);
  check("消したテープは、あとから届いてもしまわない", !has(t1.id) && /deleted/.test(last(A)[3]));
  const t2 = await mk(ska, {content: "{\"x\":2}"}); await send(A, ["EVENT", t2]);
  await send(A, ["EVENT", await mk(skb, {kind: 5, created_at: now - 4, tags: [["t", "recapp"], ["e", t2.id]]})]);
  check("ほかの人の「消して」では消さない", has(t2.id));
  const t3 = await mk(ska, {content: "{\"x\":3}"});
  await send(A, ["EVENT", await mk(skb, {kind: 5, created_at: now - 3, tags: [["t", "recapp"], ["e", t3.id]]})]); await send(A, ["EVENT", t3]);
  check("ほかの人が先に「消して」を出しても、本人の記録は止められない", has(t3.id));
  // 部屋（非公開）の記録は z でたずねられる
  const z = await mk(ska, {tags: [["t", "recapp"], ["z", "room1"]], content: "sealed"}); await send(A, ["EVENT", z]);
  const C = port(); await R.handle(sql, JSON.stringify(["REQ", "r", {"#z": ["room1"], limit: 10}]), C, () => [A, B, C], now);
  check("部屋の印（z）でたずねると、その部屋の記録だけ", C.got.filter(m => m[0] === "EVENT").length === 1 && C.got[0][2].id === z.id);
  console.log(log.join("\n")); console.log(process.exitCode ? "NG あり" : "すべて OK");
})();
