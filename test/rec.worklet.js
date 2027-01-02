// マイクの音を、再生と同じ時計（何番目の音の粒か）といっしょに受け取る
class HkRec extends AudioWorkletProcessor {
  constructor() {
    super(); this.b = new Float32Array(4096); this.n = 0; this.f = -1; this.on = true;
    this.port.onmessage = e => { if (e.data === "end") { if (this.n) this.port.postMessage({f: this.f, d: this.b.slice(0, this.n)}); this.on = false; this.port.postMessage("done"); } };
  }
  process(ins) {
    if (!this.on) return false;
    const ch = ins[0] && ins[0][0], len = ch ? ch.length : 128, fr = currentFrame;
    for (let i = 0; i < len; i++) {
      if (this.f < 0) this.f = fr + i;
      if (!this.live && ch && ch[i] !== 0) { this.live = true; this.port.postMessage({live: fr + i}); }   // マイクが生きた（0 でない音が来た）ことを、その場で知らせる
      this.b[this.n++] = ch ? ch[i] : 0;
      if (this.n === this.b.length) { this.port.postMessage({f: this.f, d: this.b}, [this.b.buffer]); this.b = new Float32Array(4096); this.n = 0; this.f = -1; }
    }
    return true;
  }
}
registerProcessor("hk-rec", HkRec);
