// 署名の確かめ（裏側）。画面を止めずに、届いた記録が書いた本人のものかを確かめる。返すのは「はい／いいえ」だけ
let ready = null;
onmessage = async m => {
  const d = m.data || {};
  if (d.sig) { try { importScripts(d.sig); ready = self.Sig; } catch (e) { ready = null; } return; }   // 同じ場所の sig.js だけを読む
  let ok = false;
  try { if (ready && d.ev && typeof d.ev === "object") ok = (await ready.verifyEvent(d.ev)) === true; } catch (e) { ok = false; }
  postMessage({n: d.n, ok});
};
