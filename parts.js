// 光った音を声部（パート）に振り分ける。
// 手がかりは2つ: (1) 左右の音の揃い方 — 主旋律は真ん中で左右が同じ、コーラスは左右に広がって揃わないことが多い (2) 高さの近さと上下の順番
const Parts = (() => {
  const LEAD = 0, BASS = 4, EXTRA = 5, V = 5;     // 0 主旋律 / 1〜3 コーラス上・中・下 / 4 ベース / 5 振り分けられない音
  const C = {coh: 10, mid: .78, jump: .2, far: 2.2, order: 3, extra: 5, fresh: .5, low: .25};

  // 同じ高さが続く区間を1つの「音」にまとめる
  function segments(notes) {
    const open = new Map(), out = [];
    for (let t = 0; t <= notes.length; t++) { const now = new Set(notes[t] || []);
      for (const [m, s] of open) if (!now.has(m)) { s.e = t; out.push(s); open.delete(m); }
      for (const m of now) if (!open.has(m)) open.set(m, {m, s: t, e: t}); }
    return out.sort((a, b) => a.s - b.s || a.m - b.m);
  }

  // 各音の左右の揃い方（1=同じ、0=ばらばら）。ほかの音と重ならない倍音だけで測る
  function coherence(segs, notes, L, R, rate, dt, tune, fftOf) {
    const N = 8192, fft = fftOf(N), re = new Float32Array(N), im = new Float32Array(N), by = Array.from({length: notes.length}, () => []);
    segs.forEach(s => { s.ab = [0, 0, 0]; for (let t = s.s; t < s.e; t++) by[t].push(s); });
    for (let t = 0; t < notes.length; t++) { if (!by[t].length) continue;
      const c = Math.round((t+.5)*dt*rate) - N/2; if (c < 0 || c+N > L.length) continue;
      // 左を実部、右を虚部に入れ、1回の変換で両方を得る
      for (let i = 0; i < N; i++) { const w = .5 - .5*Math.cos(2*Math.PI*i/N); re[i] = L[c+i]*w; im[i] = R[c+i]*w; } fft(re, im);
      for (const s of by[t]) for (let h = 1; h <= 6; h++) { const q = s.m + 12*Math.log2(h);
        if (notes[t].some(o => { if (o === s.m) return false; for (let k = 1; k <= 8; k++) if (Math.abs(o + 12*Math.log2(k) - q) < .9) return true; return false; })) continue;
        const b = 440*2**((q+tune-69)/12)*N/rate, r = Math.max(2, Math.floor(b*.02)), i0 = Math.round(b); let a = 0, d = 0, x = 0;
        for (let i = i0-r; i <= i0+r; i++) { const j = N-i, lr = (re[i]+re[j])/2, li = (im[i]-im[j])/2, rr = (im[i]+im[j])/2, ri = (re[j]-re[i])/2; a += lr*lr+li*li; d += rr*rr+ri*ri; x += lr*rr+li*ri; }
        s.ab[0] += a; s.ab[1] += d; s.ab[2] += x; } }
    segs.forEach(s => { s.c = s.ab[0]*s.ab[1] > 0 ? s.ab[2]/Math.sqrt(s.ab[0]*s.ab[1]) : null; delete s.ab; });
  }

  // 音を順に見て、声部への割り当て方を複数の候補で追いかけ、全体で一番無理のないものを選ぶ
  function assign(segs, stereo) {
    const lows = segs.map(s => s.m).sort((a, b) => a-b), split = lows[Math.floor(lows.length*.22)] + 1;
    let beam = [{k: 0, v: Array(V).fill(null), back: null, last: -1}];
    for (const s of segs) { const next = new Map(), len = Math.min(2.5, .5 + (s.e-s.s)/8);
      for (const b of beam) for (let p = 0; p <= EXTRA; p++) { let k = b.k;
        if (p === EXTRA) k += C.extra*len*.5;
        else {
          const q = b.v[p]; if (q && q.e > s.s+1) continue;
          if (stereo && s.c != null) k += (p === LEAD ? C.mid - s.c : s.c - C.mid)*C.coh*len*.5; else if (stereo && p === LEAD) k += .4;
          if (q) { const g = Math.max(0, s.s-q.e), w = Math.exp(-g/24); k += Math.min(C.far, Math.abs(s.m-q.m)*C.jump)*w; } else k += C.fresh;
          if (p === BASS) k += Math.max(0, s.m-split)*C.low; else if (p !== LEAD) k += Math.max(0, split-2-s.m)*C.low;
          for (let o = stereo ? 1 : 0; o < V; o++) { const r = b.v[o]; if (!r || o === p || (stereo && p === LEAD)) continue; if (r.e > s.s ? (o < p ? r.m < s.m : r.m > s.m) : false) k += C.order; else if (r.e <= s.s && s.s-r.e < 16 && (o < p ? r.m < s.m-2 : r.m > s.m+2)) k += .5; }
        }
        const v = b.v.slice(); if (p < V) v[p] = {m: s.m, e: s.e};
        const key = v.map(x => x ? x.m+'.'+x.e : '').join('|'), old = next.get(key); if (!old || old.k > k) next.set(key, {k, v, back: b, last: p}); }
      beam = [...next.values()].sort((a, b) => a.k-b.k).slice(0, 120); }
    let b = beam[0]; for (let i = segs.length-1; i >= 0; i--) { segs[i].p = b.last; b = b.back; }
  }

  function run(notes, mid, side, rate, dt, tune, fftOf) {
    const segs = segments(notes); let stereo = false;
    if (side) { const L = new Float32Array(mid.length), R = new Float32Array(mid.length); for (let i = 0; i < L.length; i++) { L[i] = mid[i]+side[i]; R[i] = mid[i]-side[i]; }
      coherence(segs, notes, L, R, rate, dt, tune, fftOf); const c = segs.map(s => s.c).filter(x => x != null).sort((a, b) => a-b); stereo = c.length > 10 && c[Math.floor(c.length*.35)] < .7 && c[Math.floor(c.length*.93)] > .8; }
    assign(segs, stereo);
    const parts = notes.map(a => a.map(() => EXTRA)); for (const s of segs) for (let t = s.s; t < s.e; t++) parts[t][notes[t].indexOf(s.m)] = s.p;
    return {parts, stereo};
  }
  return {run, C, segments, coherence, assign};
})();
if (typeof module !== 'undefined') module.exports = Parts;
