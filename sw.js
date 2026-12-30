// Tape chat：電波がなくても開けるように（この端末の中だけ）。テスト版と運用版は別々にしまう
// ・アプリの画面：まず取りに行き、だめならしまったもの（新しい版がすぐ届く）
// ・言葉・部品：しまったものをすぐ出し、裏で新しくする
// ・テープの音：指紋（sha256）が合うものだけしまい、次からはしまったものを出す（中身は変わらない）。合わせて 150MB まで
const TEST = self.location.pathname.includes("/test/"), V = "1", APP = "tc-" + (TEST ? "test" : "live") + "-v" + V, SND = "tc-snd-v1", SNDMAX = 150e6;
const UP = TEST ? "../" : "./", LANGS = ["en", "zh", "hi", "es", "ar", "fr", "pt", "ru", "id"];
const PRE = ["./", "verify.js", "rec.worklet.js", "icon.svg", "icon-180.png", UP + "sig.js", ...LANGS.map(l => UP + "i18n/" + l + ".js")];
self.addEventListener("install", e => { e.waitUntil(caches.open(APP).then(c => Promise.all(PRE.map(u => c.add(new Request(u, {cache: "reload"})).catch(() => {})))).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("tc-" + (TEST ? "test" : "live") + "-") && k !== APP).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
async function fresh(r) {   // 画面：まず取りに行く（4秒で返事がなければ、しまったもの）
  const c = await caches.open(APP);
  try { const res = await Promise.race([fetch(r), new Promise((_, ng) => setTimeout(() => ng(new Error("t")), 4000))]); if (res && res.ok) c.put(new Request(new URL("./", self.location).href), res.clone()); return res; }
  catch (e) { return (await c.match(new URL("./", self.location).href)) || (await c.match(r, {ignoreSearch: true})) || Response.error(); }
}
async function quick(r) {   // 言葉・部品：しまったものをすぐ、裏で新しく
  const c = await caches.open(APP), hit = await c.match(r, {ignoreSearch: true});
  const net = fetch(r).then(res => { if (res && res.ok) c.put(r, res.clone()); return res; }).catch(() => null);
  return hit || (await net) || Response.error();
}
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
async function sound(r, x) {   // テープの音：指紋が合うものだけ。どの置き場の住所でも、同じ指紋なら同じもの
  const c = await caches.open(SND), key = "https://snd.invalid/" + x, hit = await c.match(key); if (hit) return hit;
  const res = await fetch(r); if (!res.ok) return res;
  try { const ab = await res.clone().arrayBuffer(); if (hex(await crypto.subtle.digest("SHA-256", ab)) === x && ab.byteLength < 40e6) { await c.put(key, new Response(ab, {headers: {"content-type": res.headers.get("content-type") || "application/octet-stream", "x-n": String(ab.byteLength)}})); trim(c); } } catch (e) {}
  return res;
}
async function trim(c) {   // 合わせて 150MB をこえたら、古くしまったものから手放す
  const ks = await c.keys(); let tot = 0; const ns = [];
  for (const k of ks) { const m = await c.match(k); const n = Number(m && m.headers.get("x-n")) || 0; ns.push([k, n]); tot += n; }
  for (const [k, n] of ns) { if (tot <= SNDMAX) break; await c.delete(k); tot -= n; }
}
self.addEventListener("fetch", e => {
  const r = e.request; if (r.method !== "GET") return;
  const u = new URL(r.url), m = u.pathname.match(/\/([0-9a-f]{64})(?:\.[a-z0-9]{1,5})?$/);
  if (u.origin !== self.location.origin) { if (m) e.respondWith(sound(r, m[1])); return; }   // 外は、テープの音だけ（中継や置き場への送りものには触れない）
  if (!TEST && u.pathname.includes("/test/")) return;   // 運用版のしまい場所は、テスト版に手を出さない
  if (r.mode === "navigate") e.respondWith(fresh(r)); else if (/\.(js|svg|png)$/.test(u.pathname)) e.respondWith(quick(r));
});
