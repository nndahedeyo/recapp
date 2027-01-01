// Tape chat 専用の中継（の中身）：Tape chat の記録だけを、署名を確かめてからしまい、たずねられたら返す。jeni の中継と同じ作り。
// Tape chat ならではの決まり：プロフィールなど「差しかえる記録」は新しい1つだけ残す。「消して」（NIP-09）は、書いた本人の記録だけを消し、二度としまわない。
// しまい場所は「sql」（Cloudflare の Durable Object の SQLite。試験では node:sqlite）で、形は同じ。
// だれでも同じものを立てられるように、外の部品は使わない（署名は app/sig.js）。
import Sig from "../sig.js";

export const TAGS = ["recapp", "recapp-test"];   // 運用版とテスト版の目印（たずねる側がどちらかでしぼる）
export const KINDS = [4160, 14160, 14161, 4162, 4163, 34163, 5, 1984, 34164, 4164];   // テープ・プロフィール・パスキーの控え・つなぐ・部屋の鍵の控え・テープの鍵の束・消して・通報・運営の一覧・名前を変える
const REPL = [14160, 14161], ADDR = [34163, 34164];   // 差しかえ（書いた人ごとに1つ）・範囲つきの差しかえ（d ごとに1つ）
const MAXRAW = 131072, MAXSUBS = 20, MAXLIMIT = 500, PERMIN = 120, HEX64 = /^[0-9a-f]{64}$/, HEX128 = /^[0-9a-f]{128}$/;

export function init(sql) {
  sql.exec("CREATE TABLE IF NOT EXISTS ev (id TEXT PRIMARY KEY, pubkey TEXT NOT NULL, kind INTEGER NOT NULL, created_at INTEGER NOT NULL, raw TEXT NOT NULL)");
  sql.exec("CREATE INDEX IF NOT EXISTS ev_t ON ev(created_at)");
  sql.exec("CREATE INDEX IF NOT EXISTS ev_a ON ev(pubkey, created_at)");
  sql.exec("CREATE TABLE IF NOT EXISTS who (pubkey TEXT PRIMARY KEY, first INTEGER NOT NULL)");   // その鍵をはじめて見た時刻（入口の「できたばかりの鍵」に使う）
  sql.exec("CREATE TABLE IF NOT EXISTS gone (id TEXT NOT NULL, pubkey TEXT NOT NULL, PRIMARY KEY (id, pubkey))");   // 消すと頼まれた記録（二度としまわない）
}
// 形と中身の確かめ（署名は別）
export function shapeOk(ev, raw, now = Math.floor(Date.now() / 1000)) {
  if (!ev || typeof ev !== "object" || raw.length > MAXRAW) return "too big or bad";
  if (!HEX64.test(ev.id) || !HEX64.test(ev.pubkey) || !HEX128.test(ev.sig || "")) return "bad fields";
  if (!KINDS.includes(ev.kind) || !Number.isInteger(ev.created_at) || typeof ev.content !== "string" || !Array.isArray(ev.tags)) return "not tape chat";
  if (!ev.tags.every(t => Array.isArray(t) && t.every(x => typeof x === "string")) || !ev.tags.some(t => t[0] === "t" && TAGS.includes(t[1]))) return "not tape chat";
  if (ev.created_at > now + 600) return "from the future";
  return "";
}
export function matches(f, ev) {
  if (f.ids && !f.ids.includes(ev.id)) return false;
  if (f.authors && !f.authors.includes(ev.pubkey)) return false;
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  if (f.since && ev.created_at < f.since) return false;
  if (f.until && ev.created_at > f.until) return false;
  for (const k in f) if (k[0] === "#" && k.length === 2 && Array.isArray(f[k])) { const n = k[1]; if (!ev.tags.some(t => t[0] === n && f[k].includes(t[1]))) return false; }
  return true;
}
const strs = (a, re) => Array.isArray(a) && a.length <= 500 && a.every(x => typeof x === "string" && (!re || re.test(x)));
export function cleanFilter(f) {
  if (!f || typeof f !== "object") return null; const o = {};
  if (f.ids !== undefined) { if (!strs(f.ids, HEX64)) return null; o.ids = f.ids; }
  if (f.authors !== undefined) { if (!strs(f.authors, HEX64)) return null; o.authors = f.authors; }
  if (f.kinds !== undefined) { if (!Array.isArray(f.kinds) || !f.kinds.every(Number.isInteger)) return null; o.kinds = f.kinds; }
  for (const k of ["since", "until"]) if (f[k] !== undefined) { if (!Number.isInteger(f[k])) return null; o[k] = f[k]; }
  o.limit = Math.max(0, Math.min(MAXLIMIT, Number.isInteger(f.limit) ? f.limit : MAXLIMIT));
  for (const k in f) if (/^#[a-zA-Z]$/.test(k)) { if (!strs(f[k])) return null; o[k] = f[k]; }
  return o;
}
function query(sql, f, L = {e: new Set(), p: new Set()}) {
  const w = [], b = [];
  if (f.ids) { w.push(`id IN (${f.ids.map(() => "?").join(",")})`); b.push(...f.ids); }
  if (f.authors) { w.push(`pubkey IN (${f.authors.map(() => "?").join(",")})`); b.push(...f.authors); }
  if (f.kinds) { const ks = f.kinds.filter(k => KINDS.includes(k)); if (!ks.length) return []; w.push(`kind IN (${ks.join(",")})`); }
  if (f.since) { w.push("created_at >= ?"); b.push(f.since); }
  if (f.until) { w.push("created_at <= ?"); b.push(f.until); }
  const out = []; let off = 0;
  // タグでしぼるぶん多めに読み、条件に合うものだけを limit まで返す（新しい順）
  while (out.length < f.limit && off < 20000) {
    const rows = sql.exec(`SELECT raw FROM ev${w.length ? " WHERE " + w.join(" AND ") : ""} ORDER BY created_at DESC, id LIMIT ${MAXLIMIT} OFFSET ${off}`, ...b).toArray();
    if (!rows.length) break; off += rows.length;
    for (const r of rows) { const ev = JSON.parse(r.raw); if (ev.kind !== 34164 && (L.e.has(ev.id) || L.p.has(ev.pubkey))) continue; if (matches(f, ev)) { out.push(ev); if (out.length >= f.limit) break; } }
    if (rows.length < MAXLIMIT) break;
  }
  return out;
}
// 運営の一覧（運営の鍵の、いちばん新しい ban・pass）。ban：出さない・しまわないテープ（e）と人（p）／pass：入口を通れる人（p）
function modLists(sql, mods) {
  const o = {e: new Set(), p: new Set(), pass: new Set()}; if (!mods.length) return o;
  for (const r of sql.exec(`SELECT raw FROM ev WHERE kind = 34164 AND pubkey IN (${mods.map(() => "?").join(",")})`, ...mods).toArray()) {
    const ev = JSON.parse(r.raw), d = (ev.tags.find(t => t[0] === "d") || [])[1];
    for (const t of ev.tags) if (HEX64.test(t[1] || "")) { if (d === "ban" && (t[0] === "e" || t[0] === "p")) o[t[0]].add(t[1]); if (d === "pass" && t[0] === "p") o.pass.add(t[1]); }
  }
  return o;
}
const isPub = ev => ev.kind === 4160 && !ev.tags.some(t => t[0] === "z");   // 公開のテープ（部屋の印がない）
// 入口・運営の決まり。cfg：{mods：運営の鍵, gate："off"｜"new"｜"pass", newPerDay, newDays}（どれも Worker の設定で切りかえる。はじめは "off"）
function gateWhy(sql, ev, cfg, now, L) {
  if (ev.kind === 34164 && !cfg.mods.includes(ev.pubkey)) return "blocked: operator only";
  if (L.p.has(ev.pubkey) || L.e.has(ev.id)) return "blocked: removed by operator";
  if (!isPub(ev) || cfg.mods.includes(ev.pubkey) || L.pass.has(ev.pubkey)) return "";
  if (cfg.gate === "pass") return "blocked: publishing needs a pass";
  if (cfg.gate === "new") {
    const f = sql.exec("SELECT first FROM who WHERE pubkey = ?", ev.pubkey).toArray(), first = f.length ? f[0].first : now;
    if (now - first < cfg.newDays * 86400) { const n = sql.exec("SELECT raw FROM ev WHERE pubkey = ? AND kind = 4160 AND created_at >= ?", ev.pubkey, now - 86400).toArray().filter(r => isPub(JSON.parse(r.raw))).length; if (n >= cfg.newPerDay) return "rate-limited: new keys can publish " + cfg.newPerDay + " a day"; }
  }
  return "";
}
const CFG0 = {mods: [], gate: "off", newPerDay: 3, newDays: 7};
// ひとつの知らせ（つなぎ口から届いた文）を扱う。send：その口へ返す、each：開いている口ぜんぶ、att：口ごとの覚え
export async function handle(sql, msg, me, all, now = Math.floor(Date.now() / 1000), cfg0 = {}) {
  const cfg = {...CFG0, ...cfg0}; cfg.mods = (cfg.mods || []).filter(x => HEX64.test(x));
  let m; try { m = JSON.parse(msg); } catch (e) { return me.send(JSON.stringify(["NOTICE", "bad json"])); }
  if (!Array.isArray(m)) return;
  const att = me.att();
  if (m[0] === "EVENT") {
    const ev = m[1], id = ev && typeof ev.id === "string" ? ev.id : "";
    const min = Math.floor(now / 60); if (att.m !== min) { att.m = min; att.n = 0; }
    if (++att.n > PERMIN) { me.save(att); return me.send(JSON.stringify(["OK", id, false, "rate-limited: slow down"])); }
    me.save(att);
    const raw = JSON.stringify(ev || null), why = shapeOk(ev, raw, now);
    if (why) return me.send(JSON.stringify(["OK", id, false, "blocked: " + why]));
    if (sql.exec("SELECT 1 FROM ev WHERE id = ?", id).toArray().length) return me.send(JSON.stringify(["OK", id, true, "duplicate:"]));
    if (!(await Sig.verifyEvent(ev))) return me.send(JSON.stringify(["OK", id, false, "invalid: bad signature"]));
    const clean = {id: ev.id, pubkey: ev.pubkey, created_at: ev.created_at, kind: ev.kind, tags: ev.tags, content: ev.content, sig: ev.sig};
    const L = modLists(sql, cfg.mods), gw = gateWhy(sql, ev, cfg, now, L); if (gw) return me.send(JSON.stringify(["OK", id, false, gw]));
    sql.exec("INSERT OR IGNORE INTO who (pubkey, first) VALUES (?, ?)", ev.pubkey, now);
    if (sql.exec("SELECT 1 FROM gone WHERE id = ? AND pubkey = ?", id, ev.pubkey).toArray().length) return me.send(JSON.stringify(["OK", id, false, "blocked: deleted"]));   // 本人が消したものだけ（ほかの人の「消して」では止めない）
    // 差しかえる記録：同じ書き手（と d）の、より新しいものがあればしまわない。古いものは消す
    if (REPL.includes(ev.kind) || ADDR.includes(ev.kind)) {
      const d = ADDR.includes(ev.kind) ? ((ev.tags.find(t => t[0] === "d") || [])[1] || "") : null;
      const same = sql.exec("SELECT id, created_at, raw FROM ev WHERE pubkey = ? AND kind = ?", ev.pubkey, ev.kind).toArray().filter(r => d === null || (((JSON.parse(r.raw).tags.find(t => t[0] === "d") || [])[1] || "") === d));
      if (same.some(r => r.created_at > ev.created_at || (r.created_at === ev.created_at && r.id < ev.id))) return me.send(JSON.stringify(["OK", id, true, "duplicate: have newer"]));
      for (const r of same) sql.exec("DELETE FROM ev WHERE id = ?", r.id);
    }
    // 消して：書いた本人の記録だけを消し、覚えておく（あとから届いてもしまわない）
    if (ev.kind === 5) for (const t of ev.tags) if (t[0] === "e" && HEX64.test(t[1] || "")) {
      const r = sql.exec("SELECT pubkey FROM ev WHERE id = ?", t[1]).toArray();
      if (r.length && r[0].pubkey !== ev.pubkey) continue;   // ほかの人の記録は消さない
      sql.exec("DELETE FROM ev WHERE id = ? AND pubkey = ?", t[1], ev.pubkey); sql.exec("INSERT OR IGNORE INTO gone (id, pubkey) VALUES (?, ?)", t[1], ev.pubkey);
    }
    sql.exec("INSERT OR IGNORE INTO ev (id, pubkey, kind, created_at, raw) VALUES (?, ?, ?, ?, ?)", clean.id, clean.pubkey, clean.kind, clean.created_at, JSON.stringify(clean));
    me.send(JSON.stringify(["OK", id, true, ""]));
    for (const o of all()) { const a = o.att(); for (const s in a.subs || {}) if (a.subs[s].some(f => matches(f, clean))) { try { o.send(JSON.stringify(["EVENT", s, clean])); } catch (e) {} break; } }
    return;
  }
  if (m[0] === "REQ") {
    const sid = typeof m[1] === "string" ? m[1].slice(0, 64) : ""; if (!sid) return;
    const fs = m.slice(2, 12).map(cleanFilter);
    if (!fs.length || fs.some(f => !f)) return me.send(JSON.stringify(["CLOSED", sid, "invalid: bad filter"]));
    att.subs = att.subs || {}; if (!att.subs[sid] && Object.keys(att.subs).length >= MAXSUBS) return me.send(JSON.stringify(["CLOSED", sid, "rate-limited: too many subscriptions"]));
    att.subs[sid] = fs.map(({limit, ...f}) => f); me.save(att);
    const seen = new Set();
    const L = modLists(sql, cfg.mods);   // 運営が外したものは返さない（一覧を外せば、また返す）
    for (const f of fs) for (const ev of query(sql, f, L)) if (!seen.has(ev.id)) { seen.add(ev.id); me.send(JSON.stringify(["EVENT", sid, ev])); }
    return me.send(JSON.stringify(["EOSE", sid]));
  }
  if (m[0] === "CLOSE") { const sid = String(m[1] || ""); if (att.subs) { delete att.subs[sid]; me.save(att); } return; }
}
