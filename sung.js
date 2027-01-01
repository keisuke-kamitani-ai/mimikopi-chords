// 歌われている音の推定。Spotify の Basic Pitch（vendor/ に同梱、Apache-2.0）で、どの高さの音が鳴っているかを端末の中で調べる。
const Sung = (() => {
  const SR = 22050, HOP = 256, LEN = SR*2 - HOP, EDGE = 15, STEP = LEN - 2*EDGE*HOP, LO = 21;
  // on/keep: 鳴り始め・鳴り続けのしきい値, over: 倍音らしさの減点, len: 最短の長さ（区間数）。楽譜のある実曲と合成音で調整
  const WIDE = {on: .25, keep: .17, over: .2, len: 2};    // 取りこぼしを減らす（和音の推定に使う）
  const SURE = {on: .36, keep: .22, over: .3, len: 3};    // 確かな音だけ（鍵盤に出す）
  let model = null;
  const load = (tf, url) => model ||= tf.loadGraphModel(url).catch(e => { model = null; throw e; });

  // モノラルの音を 22050Hz に変える（帯域制限つき）
  function resample(x, rate) {
    if (rate === SR) return x;
    const r = rate/SR, c = Math.min(1, 1/r)*.92, n = Math.floor(x.length/r), o = new Float32Array(n), H = Math.ceil(12/c), Q = 64;
    const tb = new Float32Array((H+1)*Q + 1); for (let i = 0; i < tb.length; i++) { const t = i/Q, w = .5 + .5*Math.cos(Math.PI*Math.min(1, t/H)); tb[i] = (t ? Math.sin(Math.PI*t*c)/(Math.PI*t) : c)*w; }
    for (let i = 0; i < n; i++) { const p = i*r, a = Math.max(0, Math.ceil(p-H)), b = Math.min(x.length-1, Math.floor(p+H)); let s = 0; for (let k = a; k <= b; k++) s += x[k]*tb[Math.round(Math.abs(k-p)*Q)]; o[i] = s; }
    return o;
  }

  // 戻り値: 時刻番号ごとの88音の強さ（0〜1）。dt は1つの時刻番号の長さ（秒）
  // tune: 曲全体の音の高さのずれ（半音単位）。再生速度をわずかに変えたと見なして打ち消す
  async function activity(tf, url, x, rate, dt, tick, tune = 0) {
    rate *= 2**(-tune/12); dt *= 2**(tune/12);
    const m = await load(tf, url), y = resample(x, rate), slots = Math.floor(y.length/SR/dt), sum = new Float32Array(slots*88), cnt = new Uint16Array(slots), N = Math.ceil((y.length + EDGE*HOP)/STEP);
    let peak = 1e-4; for (const v of y) peak = Math.max(peak, Math.abs(v));
    for (let w = 0; w < N; w++) {
      const off = w*STEP - EDGE*HOP, b = new Float32Array(LEN); for (let i = 0; i < LEN; i++) { const p = off+i; if (p >= 0 && p < y.length) b[i] = y[p]/peak; }
      const t = tf.tensor(b, [1, LEN, 1]), r = m.execute(t, ['Identity_1']), d = await r.data(), F = r.shape[1]; t.dispose(); r.dispose();
      for (let j = EDGE; j < F-EDGE; j++) { const s = Math.floor((off + j*HOP)/SR/dt); if (s < 0 || s >= slots) continue; cnt[s]++; for (let k = 0; k < 88; k++) sum[s*88+k] += d[j*88+k]; }
      tick?.((w+1)/N);
    }
    for (let s = 0; s < slots; s++) if (cnt[s]) for (let k = 0; k < 88; k++) sum[s*88+k] /= cnt[s];
    return sum;
  }

  // 強さ → 各時刻の音（MIDI番号、最大8個）。一度鳴り始めた音は、少し弱くなっても続いていると見なす
  function pick(act, {on, keep, over, len} = WIDE) {
    const near = .6;
    const T = act.length/88;
    // 半音隣が同時に光るのは、たいてい1人の声が2つの鍵盤の間にあるとき。強い方だけを残す
    const a0 = act; act = a0.slice();
    for (let t = 0; t < T; t++) for (let k = 1; k < 87; k++) { const i = t*88+k, v = a0[i]; if (Math.max(a0[i-1], a0[i+1]) > v && v < near) act[i] = 0; }
    // 下に強い音があると、そのオクターブ上（12）や1オクターブ+5度上（19）は倍音のことが多いので差し引く
    for (let t = 0; t < T; t++) for (let k = 87; k >= 12; k--) act[t*88+k] -= over*Math.max(a0[t*88+k-12], k >= 19 ? .7*a0[t*88+k-19] : 0);
    const out = Array.from({length: T}, () => []);
    for (let k = 36-LO; k <= 88-LO; k++) for (let t = 0; t < T;) {
      if (act[t*88+k] < keep) { t++; continue; }
      let e = t, top = 0; while (e < T && (act[e*88+k] >= keep || act[(e+1)*88+k] >= keep))   // 1区間だけの途切れはつなぐ
        { top = Math.max(top, act[e*88+k]); e++; }
      if (top >= on && e - t >= len) for (let j = t; j < e; j++) out[j].push([k+LO, act[j*88+k]]);
      t = e;
    }
    return out.map(a => a.sort((x, y) => y[1]-x[1]).slice(0, 8).map(x => x[0]).sort((x, y) => x-y));
  }
  // 歌われている音から、和音の推定に使う響き（全体の12音 + 低音の12音）を作る
  function chroma(act, notes) {
    const out = new Uint8Array(notes.length*24);
    notes.forEach((ns, t) => { const c = new Float32Array(24);
      for (const m of ns) { const v = act[t*88+m-LO]; c[m%12] = Math.max(c[m%12], v); if (m < ns[0]+5) c[12+m%12] = Math.max(c[12+m%12], v); }
      const a = Math.max(...c.subarray(0, 12), 1e-6), b = Math.max(...c.subarray(12), 1e-6);
      for (let i = 0; i < 12; i++) { out[t*24+i] = 255*Math.sqrt(c[i]/a); out[t*24+12+i] = 255*c[12+i]/b; } });
    return out;
  }
  return {WIDE, SURE, activity, pick, chroma, resample};
})();
if (typeof module !== 'undefined') module.exports = Sung;
