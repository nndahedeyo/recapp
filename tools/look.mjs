// 本物の公開ページを、iPhone の Safari に近い形（WebKit）と Chrome で開いて、動いているかを確かめる（見るだけ。録らない・送らない）
import {webkit, chromium, devices} from "playwright";
import fs from "fs";
const BASE = process.env.SITE || "https://nndahedeyo.github.io/recapp/";
const PAGES = ["test/?room", "test/", "test/?a=1", "?a=1"];
const out = []; fs.mkdirSync("look", {recursive: true});
for (const [bn, bt, dv] of [["webkit", webkit, devices["iPhone 13"]], ["chromium", chromium, {viewport: {width: 390, height: 844}}]]) {
  const b = await bt.launch();
  for (const pg of PAGES) {
    const c = await b.newContext({...dv, locale: "ja-JP"}), p = await c.newPage(), errs = [], fails = [];
    p.on("pageerror", e => errs.push(e.message)); p.on("console", m => { if (m.type() === "error") errs.push("console: " + m.text()); });
    p.on("requestfailed", r => fails.push(r.url() + " " + (r.failure() || {}).errorText));
    let st = null, fin = "", r = {};
    try { const res = await p.goto(BASE + pg, {waitUntil: "load", timeout: 30000}); st = res && res.status(); fin = p.url();
      await p.waitForTimeout(6000);
      r = await p.evaluate(() => ({app: !!window.__recapp, rf: typeof RF === "undefined" ? "なし" : RF, net: window.__recapp ? window.__recapp.net.up : -1, items: window.__recapp ? window.__recapp.items.size : -1, sheet: (document.getElementById("sheet") || {}).hidden === false, text: document.body.innerText.slice(0, 160)}));
      if (r.sheet) { const f = await p.$('[data-act="first"]'); if (f) { await f.click(); await p.waitForTimeout(800); } }
      await p.click('[data-act="new"]', {timeout: 3000}).catch(e => errs.push("新しいテープを押せない: " + e.message.split("\n")[0]));
      await p.waitForTimeout(800);
      r.newTape = await p.evaluate(() => [...document.querySelectorAll("#tp [data-act]")].map(b => b.dataset.act).join());
    } catch (e) { errs.push("開けない: " + e.message.split("\n")[0]); }
    const name = `${bn}_${pg.replace(/[^a-z0-9]/gi, "_") || "root"}`; await p.screenshot({path: `look/${name}.png`}).catch(() => {});
    out.push({browser: bn, page: pg, status: st, final: fin, ...r, errs: errs.slice(0, 8), fails: fails.slice(0, 8)}); await c.close();
  }
  await b.close();
}
fs.writeFileSync("look/result.json", JSON.stringify(out, null, 1)); console.log(JSON.stringify(out, null, 1));
