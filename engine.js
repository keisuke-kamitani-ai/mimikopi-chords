// 和音解析エンジン（画面に依存しない）。音の配列を受け取り、0.125秒ごとの響きから和音の並びを推定する。
const Engine = (() => {
  const GRID = 0.125;            // 解析結果の時間刻み（秒）
  const LO = 36, HI = 96;        // 扱う音域 C2〜C7
  const NAMES = ['C','D♭','D','E♭','E','F','F♯','G','A♭','A','B♭','B'];
  const SHARP = ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
  // 和音の種類: 構成音（半音）, prior は珍しい種類を選びにくくする控えめな減点
  const Q = {
    '':     {iv:[0,4,7],    prior:0},
    'm':    {iv:[0,3,7],    prior:0},
    '7':    {iv:[0,4,7,10], prior:.032},
    'm7':   {iv:[0,3,7,10], prior:.032},
    'maj7': {iv:[0,4,7,11], prior:.044},
    'sus4': {iv:[0,5,7],    prior:.03},
    'dim':  {iv:[0,3,6],    prior:.03},
    'm7♭5': {iv:[0,3,6,10], prior:.03},
    // ここから下は、楽譜や手直しで使う種類。自動の推定では候補にしない
    '6':    {iv:[0,4,7,9]}, 'add9': {iv:[0,4,7,2]}, 'maj9': {iv:[0,4,7,11,2]}, 'm9': {iv:[0,3,7,10,2]}, '7sus4': {iv:[0,5,7,10]},
    'dim7': {iv:[0,3,6,9]}, 'maj7♯11': {iv:[0,4,7,11,6]}, '6♯11': {iv:[0,4,7,9,6]},
  };
  // 働きを考えるときに、飾りの音を除いた元の形として扱う
  const PLAIN = {'6':'', 'add9':'', 'maj9':'maj7', 'm9':'m7', '7sus4':'sus4', 'dim7':'dim', 'maj7♯11':'maj7', '6♯11':''};
  const KINDS = ['','m','7','m7','maj7','sus4','dim','m7♭5','6','add9','maj9','m9','7sus4','dim7'];
  const CH = [];
  for (let r = 0; r < 12; r++) for (const q in Q) { if (Q[q].prior == null) continue;
    const t = new Float32Array(12);
    Q[q].iv.forEach((i, k) => t[(r + i) % 12] = [1, 1, .8, .75][k]);
    const n = Math.hypot(...t);
    CH.push({r, q, t: t.map(x => x / n), prior: Q[q].prior});
  }

  // ---- FFT ----
  function makeFFT(n) {
    const cos = new Float32Array(n/2), sin = new Float32Array(n/2), rev = new Uint32Array(n), bits = Math.log2(n);
    for (let i = 0; i < n/2; i++) { cos[i] = Math.cos(2*Math.PI*i/n); sin[i] = Math.sin(2*Math.PI*i/n); }
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits-1-b); rev[i] = r; }
    return (re, im) => {
      for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let s = 2; s <= n; s *= 2) { const h = s/2, st = n/s;
        for (let i = 0; i < n; i += s) for (let k = 0; k < h; k++) {
          const c = cos[k*st], d = -sin[k*st], a = i+k, b = a+h;
          const x = re[b]*c - im[b]*d, y = re[b]*d + im[b]*c;
          re[b] = re[a]-x; im[b] = im[a]-y; re[a] += x; im[a] += y;
        } }
    };
  }

  // 低い周波数に間引く（窓付きsinc）。連続して呼べるように状態を持つ
  function makeDecimator(rate) {
    const f = Math.max(1, Math.round(rate / 12000)), L = 16*f + 1, h = new Float32Array(L);
    let s = 0;
    for (let i = 0; i < L; i++) { const x = (i - (L-1)/2) * .85 / f; h[i] = (x ? Math.sin(Math.PI*x)/(Math.PI*x) : 1) * (.5 - .5*Math.cos(2*Math.PI*i/(L-1))); s += h[i]; }
    for (let i = 0; i < L; i++) h[i] /= s;
    let tail = new Float32Array(0);
    return {rate: rate / f, push(x) {
      const b = new Float32Array(tail.length + x.length); b.set(tail); b.set(x, tail.length);
      const n = Math.max(0, Math.floor((b.length - L) / f) + 1), o = new Float32Array(n);
      for (let i = 0, p = 0; i < n; i++, p += f) { let a = 0; for (let k = 0; k < L; k++) a += b[p+k]*h[k]; o[i] = a; }
      tail = b.slice(n * f); return o;
    }};
  }

  // ---- 1区間（約0.34秒）の音 → 24個の数（全体の12音 + 低音の12音） ----
  function makeAnalyzer(fs) {
    const N = 4096, fft = makeFFT(N), win = new Float32Array(N).map((_, i) => .5 - .5*Math.cos(2*Math.PI*i/N));
    const re = new Float32Array(N), im = new Float32Array(N), mag = new Float32Array(N/2);
    const P = HI - LO + 1, M = P;
    // 声の倍音を差し引くための型: 音pが鳴ると倍音の位置にも少し音が出る
    const H = [];
    for (let p = 0; p < P; p++) { const t = []; for (let k = 1; k <= 8; k++) { const m = Math.round(p + 12*Math.log2(k)); if (m < M) t.push([m, Math.pow(.8, k-1)]); } H.push(t); }
    let tx = 0, ty = 0;          // 全体の音の高さのずれ（アカペラは下がりやすいので追従する）
    return {N, tuning: () => Math.atan2(ty, tx) / (2*Math.PI),
      reset() { tx = ty = 0; },
      frame(x) {
        let e = 0;
        for (let i = 0; i < N; i++) { re[i] = x[i]*win[i]; im[i] = 0; e += x[i]*x[i]; }
        const rms = Math.sqrt(e / N), out = new Uint8Array(24);
        if (rms < 2e-4) return out;
        fft(re, im);
        for (let i = 0; i < N/2; i++) mag[i] = Math.hypot(re[i], im[i]);
        const peaks = []; let mx = 0;
        for (let i = 12; i < N/2-2; i++) if (mag[i] > mag[i-1] && mag[i] >= mag[i+1]) {
          const a = Math.log(mag[i-1]+1e-9), b = Math.log(mag[i]+1e-9), c = Math.log(mag[i+1]+1e-9), d = .5*(a-c)/(a-2*b+c || -1);
          const m = 69 + 12*Math.log2((i+d)*fs/N/440);
          if (m > LO-1 && m < HI+1) { peaks.push([m, mag[i]]); mx = Math.max(mx, mag[i]); }
        }
        tx *= .985; ty *= .985;
        for (const [m, a] of peaks) if (a > mx*.05) { const w = Math.sqrt(a/mx), g = 2*Math.PI*(m-Math.round(m)); tx += w*Math.cos(g); ty += w*Math.sin(g); }
        const tune = Math.atan2(ty, tx)/(2*Math.PI), E = new Float32Array(M);
        for (const [m, a] of peaks) { if (a < mx*.012) continue; const q = m - tune, n = Math.round(q) - LO; if (n >= 0 && n < M) { const d = q - LO - n; E[n] += Math.sqrt(a/mx) * Math.exp(-d*d/.09); } }
        // 非負の当てはめ（乗法更新）
        const A = E.slice(), R = new Float32Array(M);
        for (let it = 0; it < 25; it++) {
          R.fill(1e-4); for (let p = 0; p < P; p++) if (A[p] > 1e-4) for (const [m, w] of H[p]) R[m] += A[p]*w;
          for (let p = 0; p < P; p++) if (A[p] > 1e-4) { let u = 0, v = .05; for (const [m, w] of H[p]) { u += E[m]*w; v += R[m]*w; } A[p] *= u / v; }
        }
        const c = new Float32Array(12), b = new Float32Array(12);
        let low = -1, top = 0; for (let p = 0; p < P; p++) top = Math.max(top, A[p]);
        for (let p = 0; p < P; p++) { const m = p + LO, pc = m % 12; c[pc] += A[p] * (m < 84 ? 1 : .4); if (low < 0 && A[p] > top*.35) low = m; }
        for (let p = 0; p < P; p++) { const m = p + LO; if (low >= 0 && m >= low && m < low + 5) b[m % 12] += A[p]; }
        const cm = Math.max(...c, 1e-6), bm = Math.max(...b, 1e-6);
        for (let i = 0; i < 12; i++) { out[i] = Math.round(255*c[i]/cm); out[12+i] = Math.round(255*b[i]/bm); }
        return out;
      }};
  }

  // ---- 響きの列 → 和音の並び ----
  // frames: {時刻番号: Uint8Array(24)}
  function decode(frames) {
    const keys = Object.keys(frames).map(Number).sort((a, b) => a - b), segs = [];
    const S = CH.length, SW = .55;
    for (let a = 0; a < keys.length;) {
      let z = a + 1; while (z < keys.length && keys[z] - keys[z-1] <= 3) z++;
      const T = z - a, sc = [], back = []; let prev = new Float32Array(S+1);
      for (let t = 0; t < T; t++) {
        const f = frames[keys[a+t]], s = new Float32Array(S+1); let n = 0, on = 0;
        for (let i = 0; i < 12; i++) { n += f[i]*f[i]; on += f[i]; } n = Math.sqrt(n) || 1;
        for (let k = 0; k < S; k++) { const c = CH[k]; let d = 0; for (let i = 0; i < 12; i++) d += c.t[i]*f[i]; s[k] = d/n + .07*f[12+c.r]/255 - c.prior; }
        s[S] = on ? .58 : 1.2; sc.push(s);
        let bi = 0; for (let k = 1; k <= S; k++) if (prev[k] > prev[bi]) bi = k;
        const cur = new Float32Array(S+1), bk = new Uint8Array(S+1);
        for (let k = 0; k <= S; k++) { const stay = prev[k], jump = prev[bi] - SW; if (stay >= jump) { cur[k] = stay + s[k]; bk[k] = k; } else { cur[k] = jump + s[k]; bk[k] = bi; } }
        const m = Math.max(...cur); for (let k = 0; k <= S; k++) cur[k] -= m;
        prev = cur; back.push(bk);
      }
      let k = 0; for (let i = 1; i <= S; i++) if (prev[i] > prev[k]) k = i;
      const path = new Uint8Array(T); for (let t = T-1; t >= 0; t--) { path[t] = k; k = back[t][k]; }
      for (let i = 0; i < T;) {
        let j = i; while (j < T && path[j] === path[i]) j++;
        const id = path[i], start = keys[a+i]*GRID, end = (keys[a+j-1]+1)*GRID;
        if (id === S) segs.push({s:start, e:end, r:null});
        else {
          const m = new Float32Array(S), bass = new Float32Array(12);
          for (let t = i; t < j; t++) { for (let q = 0; q < S; q++) m[q] += sc[t][q]/(j-i); for (let q = 0; q < 12; q++) bass[q] += frames[keys[a+t]][12+q]; }
          const c = CH[id]; let alt = 0;
          const fam = q => /^m|dim/.test(q) && q !== 'maj7' ? 1 : q === 'sus4' ? 2 : 0;
          for (let q = 0; q < S; q++) if (CH[q].r !== c.r || fam(CH[q].q) !== fam(c.q)) alt = Math.max(alt, m[q]);
          const sg = {s:start, e:end, r:c.r, q:c.q, c: Math.max(0, Math.min(1, (m[id]-alt)/.1)) * Math.max(0, Math.min(1, (m[id]-.7)/.2))};
          let b = c.r; for (const iv of Q[c.q].iv) { const p = (c.r+iv)%12; if (bass[p] > bass[b]) b = p; }
          if (b !== c.r && bass[b] > 1.6*bass[c.r]) sg.b = b;
          segs.push(sg);
        }
        i = j;
      }
      a = z;
    }
    return segs;
  }

  // ---- 調の推定: 和音の長さで重み付けし、調の中に収まる度合いを比べる ----
  const DIA = {
    major: {0:['','maj7'],2:['m','m7'],4:['m','m7'],5:['','maj7'],7:['','7','sus4'],9:['m','m7'],11:['dim','m7♭5']},
    minor: {0:['m','m7'],2:['dim','m7♭5'],3:['','maj7'],5:['m','m7'],7:['','7','m','m7','sus4'],8:['','maj7'],10:['','7']},
  };
  function findKey(segs) {
    let best = null; const ss = segs.filter(s => s.r != null); if (!ss.length) return null;
    for (const mode of ['major','minor']) for (let k = 0; k < 12; k++) {
      let v = 0;
      ss.forEach((s, i) => { const d = (s.r-k+12)%12, w = Math.min(4, s.e-s.s), ok = DIA[mode][d]?.includes(s.q);
        v += ok ? w : 0; if (ok && d === 0) v += .35*w + (i === ss.length-1 ? 1.2 : 0) + (i === 0 ? .6 : 0);
        const n = ss[i+1]; if (n && d === 7 && /^(7)?$/.test(s.q) && n.r === k && DIA[mode][0].includes(n.q)) v += 1; });
      if (!best || v > best.v) best = {k, mode, v};
    }
    return {k: best.k, mode: best.mode};
  }

  // ---- 働き: T 落ち着く / S 広がる / D 帰りたくなる / X 色づけ ----
  function role(s, key, next) {
    if (!s || s.r == null || !key) return null;
    const maj = key.mode === 'major', q = PLAIN[s.q] ?? s.q;
    // 「Ⅳ/Ⅴ」のように、低音の長2度下に和音が乗る形は、低音をルートとするドミナントの待ちの響き
    if (s.b != null && (s.r-s.b+12)%12 === 10 && !/^m(?!aj)/.test(q)) { const v = (s.b-key.k+12)%12; if (v === 7) return {f:'D', say:'宙に浮いて、帰るのを待つ'}; if (next && (next.r-s.b+12)%12 === 5) return {f:'D', say:'次の和音へ引っぱる'}; if (v === 9 && maj) return {f:'T', say:'浮いたまま、まだ続く'}; }
    if (s.b != null && (s.r-s.b+12)%12 === 7 && /^m(?!aj)/.test(q) && (s.b-key.k+12)%12 === 7) return {f:'D', say:'宙に浮いて、帰るのを待つ'};
    if (maj && s.b != null && (s.b-key.k+12)%12 === 5 && s.r === key.k) return {f:'S', say:'広がる、動き出す'};   // Ⅰ/Ⅳ は Ⅳ の上に響きを重ねた形
    const d = (s.r-key.k+12)%12, inKey = DIA[key.mode][d]?.includes(q) || (d === 7 && q === 'maj7');
    if (inKey) {
      const f = maj ? {0:'T',2:'S',4:'T',5:'S',7:'D',9:'T',11:'D'}[d] : {0:'T',2:'S',3:'T',5:'S',7:'D',8:'S',10:'D'}[d];
      const say = {T: d === 0 ? '落ち着く' : 'ほっとするが、まだ続く', S:'広がる、動き出す', D: q === 'sus4' ? '宙に浮いて待つ' : '帰りたくなる'}[f];
      return {f, say};
    }
    if (s.q === '7' || s.q === '') { const to = (s.r+5)%12; if (next && next.r === to) return {f:'D', say:'次の和音へ引っぱる'}; }
    if (maj && d === 5 && /^m/.test(s.q)) return {f:'S', say:'切なく陰る'};
    return {f:'X', say:'調の外の色づけ'};
  }

  // 度数（キーの主音から数えた番号）。移調しても変わらない
  const ROMAN = ['Ⅰ','♭Ⅱ','Ⅱ','♭Ⅲ','Ⅲ','Ⅳ','♯Ⅳ','Ⅴ','♭Ⅵ','Ⅵ','♭Ⅶ','Ⅶ'];
  const degree = (s, key) => !s || s.r == null || !key ? '' : ROMAN[(s.r-key.k+12)%12] + s.q + (s.b != null ? '/' + ROMAN[(s.b-key.k+12)%12] : '');
  // 次の和音へ移るときに、響きがどう動くか
  function flow(s, n, key, nn) {
    const A = role(s, key, n), a = A?.f, b = role(n, key, nn)?.f; if (!a || !b) return '';
    const home = n.r === key.k, W = {TT:'落ち着いたまま進む', TS:'外へ広がる', TD:'緊張へ向かう', SS:'広がりが続く', SD:'緊張が高まる', ST:'やわらかく戻る', DD:'緊張が続く', DS:'帰らずに、もう一度広がる', DT: home ? '緊張がほどけて帰る' : '帰ると見せて、別の所へ'};
    const x = A.say === '次の和音へ引っぱる' ? '引っぱられた先で、いったんほどける' : b === 'X' ? '調の外の色が入る' : a === 'X' ? 'もとの調へ戻る' : W[a+b], p = z => z.b ?? z.r, d = (p(n)-p(s)+12)%12, m = {1:'半音上へ',2:'全音上へ',10:'全音下へ',11:'半音下へ',0: s.r !== n.r ? '同じ音のまま' : ''}[d];
    return x + (m ? `（低音は${m}）` : '');
  }
  // ある音が、和音の中で何番目の音か
  const member = (m, s) => { if (!s || s.r == null) return ''; const d = ((m-s.r)%12+12)%12, has = Q[s.q].iv.includes(d), N = {0:'ルート',2:'9度',3:'♭3度',4:'3度',5:'4度',6: /♯11/.test(s.q) ? '♯11度' : '♭5度',7:'5度',9: s.q === 'dim7' ? '♭♭7度' : '6度',10:'♭7度',11:'7度'}; return has ? N[d] : s.b != null && (m-s.b)%12 === 0 ? '低音' : '和音外'; };
  const PC = {3:'♭3',4:'3',5:'4',6:'♭5',7:'5',10:'♭7',11:'7',0:'ルート'};
  const flatKey = key => !key || [1,3,5,8,10].includes((key.k + (key.mode === 'minor' ? 3 : 0)) % 12) || (key.k + (key.mode === 'minor' ? 3 : 0)) % 12 === 0;
  function pcName(pc, key) { const nm = flatKey(key) ? NAMES : SHARP, n = nm[(pc+12)%12], maj = key && (key.k + (key.mode === 'minor' ? 3 : 0)) % 12; return n === 'F♯' && [1,3,5,8,10].includes(maj) ? 'G♭' : n; }
  function chordName(s, tr = 0, key) { if (!s || s.r == null) return '–'; const k = key && {...key, k:(key.k+tr+12)%12};
    return pcName((s.r+tr+12)%12, k) + s.q + (s.b != null ? '/' + pcName((s.b+tr+12)%12, k) : ''); }

  // ---- ギター: よく使う開放の形を優先し、なければセーハの形を動かす。配列は6弦→1弦、-1は弾かない ----
  const OPEN = {'0':[-1,3,2,0,1,0],'2':[-1,-1,0,2,3,2],'4':[0,2,2,1,0,0],'7':[3,2,0,0,0,3],'9':[-1,0,2,2,2,0],
    '2m':[-1,-1,0,2,3,1],'4m':[0,2,2,0,0,0],'9m':[-1,0,2,2,1,0],
    '07':[-1,3,2,3,1,0],'27':[-1,-1,0,2,1,2],'47':[0,2,0,1,0,0],'77':[3,2,0,0,0,1],'97':[-1,0,2,0,2,0],'117':[-1,2,1,2,0,2],
    '2m7':[-1,-1,0,2,1,1],'4m7':[0,2,0,0,0,0],'9m7':[-1,0,2,0,1,0],
    '0maj7':[-1,3,2,0,0,0],'2maj7':[-1,-1,0,2,2,2],'5maj7':[-1,-1,3,2,1,0],'7maj7':[3,2,0,0,0,2],'9maj7':[-1,0,2,1,2,0],
    '2sus4':[-1,-1,0,2,3,3],'4sus4':[0,2,2,2,0,0],'9sus4':[-1,0,2,2,3,0]};
  const x = null, EF = {'':[0,2,2,1,0,0],'m':[0,2,2,0,0,0],'7':[0,2,0,1,0,0],'m7':[0,2,0,0,0,0],'maj7':[0,2,1,1,0,0],'sus4':[0,2,2,2,0,0],'7sus4':[0,2,0,2,0,0],'add9':[0,2,2,1,0,2]};
  const AF = {'':[-1,0,2,2,2,0],'m':[-1,0,2,2,1,0],'7':[-1,0,2,0,2,0],'m7':[-1,0,2,0,1,0],'maj7':[-1,0,2,1,2,0],'sus4':[-1,0,2,2,3,0],'dim':[-1,0,1,2,1,-1],'m7♭5':[-1,0,1,0,1,-1],
    '6':[x,0,2,2,2,2],'add9':[x,0,2,4,2,0],'maj9':[x,0,-1,1,0,x],'m9':[x,0,-2,0,0,x],'7sus4':[x,0,2,0,3,0],'dim7':[x,0,1,2,1,2],'maj7♯11':[x,0,1,1,2,x],'6♯11':[x,0,1,x,2,2]};
  function guitar(r, q) {
    const o = OPEN[r + q]; if (o) return o;
    const fe = (r-4+12)%12, fa = (r-9+12)%12 + (q === 'm9' && (r-9+12)%12 < 2 || q === 'maj9' && (r-9+12)%12 < 1 ? 12 : 0), useE = EF[q] && fe > 0 && (fe < fa || fa === 0), f = useE ? fe : fa;
    const plus = PLAIN[q] != null; return (useE ? EF : AF)[q].map(x => x == null || (x < 0 && !plus) ? -1 : x + f);
  }

  // ---- 合成アカペラ（見本と精度確認用）: chords=[{r,q,b,d(秒),v:[midi…]}] ----
  function synth(chords, fs, o = {}) {
    const total = chords.reduce((a, c) => a + c.d, 0), out = new Float32Array(Math.ceil((total+.4)*fs)), cents = o.cents || 0, drift = o.drift || 0;
    let seed = o.seed || 7; const rnd = () => (seed = (seed*16807) % 2147483647) / 2147483647;
    const F = [[700,1100,2600],[450,800,2600],[500,1700,2500],[350,2000,2800]];
    let t0 = 0;
    chords.forEach((c, ci) => {
      c.v.forEach((m, vi) => {
        const det = (rnd()-.5)*(o.spread ?? 14), vib = 4.6+rnd(), ph = rnd()*6, form = F[o.vowel ?? ci % 2], depth = o.vib ?? .18, hz = 440*2**((m-69)/12 + (cents+det+drift*t0)/1200);
        const K = Math.min(22, Math.floor(Math.min(5000, fs*.45)/hz)), amp = [];
        for (let k = 1; k <= K; k++) { const f = k*hz; let g = .06; form.forEach((ff, i) => g += [1,.6,.25][i]*Math.exp(-(((f-ff)/(130+60*i))**2))); amp.push((g + .5*Math.exp(-k*.8)) / Math.pow(k, .6)); }
        const nrm = Math.hypot(...amp), n0 = Math.floor(t0*fs), n1 = Math.min(out.length, Math.floor((t0+c.d+.12)*fs)); let p = rnd()*6;
        for (let n = n0; n < n1; n++) { const t = (n-n0)/fs; p += 2*Math.PI*hz*2**(depth*Math.sin(vib*6.283*t+ph)*Math.min(1, t*2)/12)/fs;
          const env = Math.min(1, t/.07)*Math.min(1, (c.d+.12-t)/.14); let s = 0, s1 = Math.sin(p), c1 = Math.cos(p), a = s1, b = c1;
          for (let k = 0; k < K; k++) { s += amp[k]*a; const na = a*c1+b*s1; b = b*c1-a*s1; a = na; }
          out[n] += s/nrm*env*(vi === 0 ? .16 : .11); }
      });
      t0 += c.d;
    });
    if (o.noise) for (let n = 0; n < out.length; n++) out[n] += (rnd()-.5)*o.noise;
    return out;
  }

  // 1曲まるごと解析。tick(割合)で進み具合を返し、途中で画面に制御を返す
  async function analyzeAll(x, rate, tick) {
    const d = makeDecimator(rate), y = d.push(x), an = makeAnalyzer(d.rate), frames = {}, half = an.N/2, n = Math.floor(y.length/d.rate/GRID), buf = new Float32Array(an.N); let cx = 0, cy = 0;
    for (let i = 0; i < n; i++) {
      const c = Math.round((i+.5)*GRID*d.rate) - half; buf.fill(0);
      for (let k = 0; k < an.N; k++) if (c+k >= 0 && c+k < y.length) buf[k] = y[c+k];
      frames[i] = an.frame(buf); if (frames[i].some(v => v)) { const a = 2*Math.PI*an.tuning(); cx += Math.cos(a); cy += Math.sin(a); }
      if (tick && i % 60 === 59) { tick(i/n); await new Promise(r => setTimeout(r)); }
    }
    return {frames, tuning: Math.atan2(cy, cx)/(2*Math.PI)};
  }
  return {flow, degree, member, KINDS, makeFFT, GRID, NAMES, SHARP, Q, PC, makeDecimator, makeAnalyzer, decode, findKey, role, pcName, chordName, guitar, synth, analyzeAll};
})();
if (typeof module !== 'undefined') module.exports = Engine;
