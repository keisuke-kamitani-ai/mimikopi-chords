// 楽譜データと録音の時間を合わせる（動的時間伸縮）。合う楽譜かどうかの判定にも使う
const Align = (() => {
  const LO = 36, NP = 61, STEP = .1, N = 4096, HOP = .04;     // STEP は拍、HOP は秒
  const unit = (M, n) => { for (let i = 0; i < M.length; i += n) { let s = 0; for (let k = 0; k < n; k++) s += M[i+k]**2; s = 1/Math.max(Math.sqrt(s), 1e-6); for (let k = 0; k < n; k++) M[i+k] *= s; } return M; };

  // 録音: 0.04秒ごとに、半音ごとの音の強さ
  function audioFeat(x, rate, tune, makeFFT) {
    const d = Math.max(1, Math.floor(rate/11025)), y = new Float32Array(Math.floor(x.length/d)); for (let i = 0; i < y.length; i++) { let s = 0; for (let k = 0; k < d; k++) s += x[i*d+k]; y[i] = s/d; }
    const r = rate/d, hop = HOP*r, T = Math.max(0, Math.floor((y.length-N)/hop)), F = new Float32Array(T*NP), fft = makeFFT(N), re = new Float32Array(N), im = new Float32Array(N), w = new Float32Array(N).map((_, i) => .5-.5*Math.cos(2*Math.PI*i/N)), map = [];
    let pk = 1e-4; for (const v of y) pk = Math.max(pk, Math.abs(v));
    for (let b = 8; b < N/2; b++) { const m = 69 + 12*Math.log2(b*r/N/440) - tune, p = Math.round(m)-LO, g = 1-Math.abs(m-Math.round(m))/.6; if (p >= 0 && p < NP) map.push([b, p, g]); }
    for (let t = 0; t < T; t++) { const o = Math.round(t*hop); for (let i = 0; i < N; i++) { re[i] = y[o+i]*w[i]/pk; im[i] = 0; } fft(re, im);
      let m = 0; for (const [b, p, g] of map) F[t*NP+p] += Math.hypot(re[b], im[b])*g;
      for (let p = 0; p < NP; p++) m += F[t*NP+p] = Math.log1p(F[t*NP+p]*10); m = m/NP*.8; for (let p = 0; p < NP; p++) F[t*NP+p] = Math.max(0, F[t*NP+p]-m); }
    return {F: unit(F, NP), T, t0: N/2/r};
  }
  function scoreFeat(notes, end) { const I = Math.floor(end/STEP), S = new Float32Array(I*NP);
    for (const [s, d, m] of notes) for (let i = Math.round(s/STEP), e = Math.max(i+1, Math.round((s+d)/STEP)); i < e && i < I; i++) [0,12,19,24,28].forEach((h, k) => { const p = m+h-LO; if (p >= 0 && p < NP) S[i*NP+p] = Math.max(S[i*NP+p], .75**k); });
    return {S: unit(S, NP), I}; }

  function run(score, x, rate, tune, makeFFT, tick) {
    const {F, T, t0} = audioFeat(x, rate, tune, makeFFT), {S, I} = scoreFeat(score.notes, score.end); if (T < I) return {cost: 1};
    const B = new Uint8Array(I*T), ADV = [1,2,3,4,5,6], PEN = [.04,0,.02,.06,.12,.18]; let D = new Float32Array(T), E = new Float32Array(T), base = 0;
    const cost = (i, j) => { let s = 0; for (let k = 0, a = i*NP, b = j*NP; k < NP; k++) s += S[a+k]*F[b+k]; return 1-s; };
    for (let j = 0; j < T; j++) D[j] = j*.175 > 60 ? 60 : j*.03;
    for (let i = 1; i < I; i++) { const o = i*T; E.fill(1e9);
      // 曲の進み方がありえる範囲だけを調べる
      for (let j = Math.max(6, i); j < T; j++) { let b = 1e9, q = 0; for (let k = 0; k < 6; k++) { const v = D[j-ADV[k]] + PEN[k]; if (v < b) { b = v; q = k; } } if (b > base+40) continue; E[j] = b + cost(i, j); B[o+j] = q; }
      [D, E] = [E, D]; base = 1e9; for (let j = 0; j < T; j++) if (D[j] < base) base = D[j];
      if (tick && i % 300 === 0) tick(i/I); }
    if (!(base < 1e8)) return {cost: 1};
    let j = 0; for (let k = 1; k < T; k++) if (D[k] < D[j]) j = k;
    const time = new Float32Array(I+1); let c = 0; for (let i = I-1; i >= 0; i--) { time[i] = j*HOP + t0; c += cost(i, j); j -= ADV[B[i*T+j]]; }
    time[I] = time[I-1] + STEP*.76; return {cost: c/I, time: Array.from(time, v => +v.toFixed(3)), step: STEP};
  }
  // 拍 → 秒
  const at = (a, beat) => { const p = Math.min(a.time.length-1, Math.max(0, beat/a.step)), i = Math.floor(p), f = p-i; return i+1 < a.time.length ? a.time[i]*(1-f) + a.time[i+1]*f : a.time[i]; };
  // 合う楽譜かどうか。似た調の別の曲でも値はある程度下がるので、同じ楽譜を後ろから読んだものより、はっきり良く合うときだけ認める
  function match(score, x, rate, tune, makeFFT, tick = () => {}) {
    const a = run(score, x, rate, tune, makeFFT, p => tick(p/2)); if (a.cost > .33) return {...a, ok: false};
    const back = {...score, notes: score.notes.map(([s, d, m, p]) => [score.end-s-d, d, m, p])}, b = run(back, x, rate, tune, makeFFT, p => tick(.5 + p/2));
    return {...a, back: b.cost, ok: a.cost < b.cost*.74};
  }
  return {run, match, at};
})();
if (typeof module !== 'undefined') module.exports = Align;
