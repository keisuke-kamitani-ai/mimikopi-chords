// 画面と再生の制御。和音の推定は engine.js が受け持つ。
// 端末に古いページが残っていて、プログラムだけ新しいときは、ページごと読み直す（部品がそろわず動かなくなるため）
const PAGE = '9', fresh = document.documentElement.dataset.v === PAGE;
if (!fresh && !location.search.includes('r=' + PAGE)) location.replace(location.pathname + '?r=' + PAGE);
else {
const $ = id => document.getElementById(id), E = Engine, G = E.GRID, PX = 46;
const el = (tag, o = {}, ...kids) => { const n = Object.assign(document.createElement(tag), o); n.append(...kids); return n; };
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }, del(k) { try { localStorage.removeItem(k); } catch {} } };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---- 状態 ----
let song = null;      // {id, kind:'file'|'demo'|'mic', title, frames, edits, off}
let src = null;       // 再生元。play pause time seek dur playing rate をそろえて持つ
let view = store.get('mimi-view') === 'chord' ? 'chord' : 'sung', wk = null, lit = null;
let scores = store.get('mimi-scores') || [], bars = [], marks = [], lead = [], deg = store.get('mimi-deg') === true, lastFile = null;
let segs = [], key = null, tr = 0, rate = 1, loop = null, cap = null, shown = -2, loadNo = 0;

// ---- 再生元 ----
function audioSrc(blob) {
  let url = URL.createObjectURL(blob), want = false; const a = new Audio(url); a.preload = 'auto';
  // 端末の都合で音源が読めなくなったら、同じ位置から開き直す
  const reload = () => { const t = a.currentTime, r = a.playbackRate, go = want; URL.revokeObjectURL(url); url = URL.createObjectURL(blob); a.src = url; a.addEventListener('loadedmetadata', () => { a.currentTime = t; a.playbackRate = r; if (go) { want = true; a.play().catch(stuck); } }, {once: true}); a.load(); };
  const stuck = e => { if (e?.name !== 'AbortError') { want = false; hush('再生を始められませんでした。もう一度「再生」を押してください。'); } };
  let tries = 0; a.addEventListener('playing', () => { tries = 0; }); a.addEventListener('pause', () => { want = false; }); a.addEventListener('error', () => { if (a.currentTime > 0 && tries++ < 2) reload(); });
  return {play: () => { want = true; if (a.error) return reload(); return a.play().catch(stuck); }, reload, pause: () => a.pause(), time: () => a.currentTime, seek: t => { a.currentTime = t; }, dur: () => a.duration || 0,
    playing: () => !a.paused && !a.ended, mute: m => { a.muted = m; }, rate: r => { a.playbackRate = r; }, end() { a.pause(); URL.revokeObjectURL(url); }};
}
function clockSrc() {   // 音を持たない再生元（別の端末の音をマイクで聴くとき）
  let base = 0, at = 0, on = false, r = 1; const now = () => on ? base + (performance.now()-at)/1000*r : base;
  return {play() { if (!on) { at = performance.now(); on = true; } }, pause() { base = now(); on = false; }, time: now, seek(t) { base = t; at = performance.now(); }, dur: () => 0, playing: () => on, mute() {}, rate(x) { base = now(); at = performance.now(); r = x; }, end() { on = false; }};
}
// ---- 保存 ----
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 4096) s += String.fromCharCode(...u.subarray(i, i+4096)); return btoa(s); };
function packFrames(f) { const k = Object.keys(f).map(Number).sort((a, b) => a-b), d = new Uint8Array(k.length*24); k.forEach((x, i) => d.set(f[x], i*24)); const runs = []; k.forEach((x, i) => { if (i && x === k[i-1]+1) runs[runs.length-1][1]++; else runs.push([x, 1]); }); return {runs, d: b64(d)}; }
function unpackFrames(o) { const f = {}; if (!o) return f; const s = atob(o.d); let p = 0; for (const [a, n] of o.runs) for (let i = 0; i < n; i++) { const u = new Uint8Array(24); for (let k = 0; k < 24; k++) u[k] = s.charCodeAt(p++); f[a+i] = u; } return f; }
// 歌声の音: 1区間ぶんを「音の番号の文字」で並べ、空白で区切る
const packNotes = n => n && n.map(a => String.fromCharCode(...a)).join(' ');
const unpackNotes = t => typeof t === 'string' ? t.split(' ').map(x => [...x].map(c => c.charCodeAt(0))) : null;
function save() {
  if (!song || song.kind === 'demo' || !(segs.length || song.edits.length)) return; const sh = sheet();
  const rec = {...song, frames: packFrames(song.frames), notes: packNotes(song.notes), parts: song.parts && song.parts.map(a => a.join('')).join(' '), ...(sh && {notes: null, parts: null, ver: null}), on: null}, k = 'mimi:' + song.id;
  const idx = (store.get('mimi') || []).filter(x => x.id !== song.id); idx.unshift({id: song.id, title: song.title, kind: song.kind});
  while (!store.set(k, rec) && idx.length > 1) { const o = idx.pop(); store.del('mimi:' + o.id); files.del(o.id); }
  store.set('mimi', idx);
}

// ---- 曲を開く ----
async function open(next, make) {
  const my = ++loadNo; stopCap(); wk?.terminate(); wk = null; loop = null; rate = 1; sel = new Set(ALL); out = 'orig'; src?.end(); src = null;
  const old = next.kind !== 'demo' && store.get('mimi:' + next.id);
  song = {frames: {}, notes: null, parts: null, edits: [], sedits: [], tried: [], sc: null, off: 0, ...next};
  if (old) Object.assign(song, {edits: old.edits || [], sedits: old.sedits || [], tried: old.tried || [], sc: old.sc || null, off: old.off || 0, frames: unpackFrames(old.frames), notes: unpackNotes(old.notes), parts: typeof old.parts === 'string' ? old.parts.split(' ').map(x => [...x].map(Number)) : null, stereo: old.stereo, tune: old.tune, ver: old.ver, title: next.title || old.title});
  $('sungmsg').textContent = ''; paintParts(); rebuild(); paintSong();
  try { const s = await make(); if (my !== loadNo) { s.end(); return; } src = s; if (s.title?.()) song.title = s.title(); }
  catch (e) { if (my !== loadNo) return; $('capbar').hidden = false; $('capmsg').textContent = e.message; return; }
  $('songs').close(); paintSong(); paintCtl(); paintParts();
}
const ask = m => { $('err').textContent = m || ''; $('okmsg').textContent = ''; paintRecent(); if (!$('songs').open) $('songs').showModal(); };
async function decodeFile(f) { const C = window.AudioContext || window.webkitAudioContext, c = new C(); try { const b = await c.decodeAudioData(await f.arrayBuffer()); const x = new Float32Array(b.length); for (let ch = 0; ch < b.numberOfChannels; ch++) { const d = b.getChannelData(ch); for (let i = 0; i < x.length; i++) x[i] += d[i] / b.numberOfChannels; } let side = null; if (b.numberOfChannels === 2) { const l = b.getChannelData(0), r = b.getChannelData(1); let d = 0, e = 0; side = new Float32Array(x.length); for (let i = 0; i < x.length; i++) { side[i] = (l[i]-r[i])/2; d += side[i]**2; e += x[i]**2; } if (d < e*.003) side = null; }
  return {x, side, rate: b.sampleRate}; } finally { c.close(); } }
async function fileIn(f) {
  if (!f) return;
  lastFile = f;
  await open({id: 'f-' + f.name + '-' + f.size, kind: 'file', title: f.name.replace(/\.\w+$/, '')}, async () => audioSrc(f));
  const me = song; if (me.id !== 'f-' + f.name + '-' + f.size) return; if (sheet()) { files.put(me.id, f); return; }
  const todo = scores.filter(s => !me.tried.includes(s.id)); if (!todo.length && me.notes && me.ver === VER) { files.put(me.id, f); return; }
  $('capbar').hidden = false; $('capbtns').hidden = true; $('capmsg').textContent = '音源を読み込んでいます';
  let bad = false;
  try { const {x, side, rate} = await decodeFile(f); if (song !== me) return;
    if (todo.length) { const a = Math.min(x.length, rate*30), t = (await E.analyzeAll(x.subarray(a, a + rate*30).length > rate*5 ? x.subarray(a, a + rate*30) : x, rate, () => {})).tuning; if (song !== me) return;
      const hit = await matchScore(me, todo, x, rate, t); if (song !== me) return; me.tried = [...new Set([...me.tried, ...todo.map(s => s.id)])];
      if (hit) { me.sc = hit; me.tune = t; rebuild(); paintParts(); save(); paintSong(); return; }
      if (me.notes && me.ver === VER) { save(); paintSong(); return; } }
    { const r = await E.analyzeAll(x, rate, p => { if (song === me) $('capmsg').textContent = `和音を解析中 ${Math.round(p*100)}%`; }); if (song !== me) return; me.frames = r.frames; me.tune = r.tuning; rebuild(); save(); } if (song !== me) return; paintSong(); await findNotes(me, x, rate, side); }
  catch { if (song === me) { bad = true; paintSong(); $('capbar').hidden = false; $('capmsg').textContent = 'この音源は読み込めませんでした。MP3、M4A、WAVを試してください。'; } }
  finally { if (!bad && song === me) files.put(me.id, f); }   // 解析と重なるとメモリを使いすぎるので、終わってから残す
}

// ---- 楽譜データ: この端末に入れた楽譜と音源が合えば、推定の代わりに楽譜の音と和音を使う ----
const sheet = () => song?.sc ? scores.find(s => s.id === song.sc.id) || null : null;
const edits = () => sheet() ? song.sedits : song.edits;
function matchScore(me, list, x, rate, tune) {
  return new Promise(done => { const w = new Worker('align-worker.js?v=9'), end = r => { w.terminate(); done(r); };
    w.onerror = e => { e.preventDefault(); end(null); }; w.onmessage = ({data: d}) => { if (song !== me) return end(null); if (d.p != null) $('capmsg').textContent = `楽譜と音源を合わせています ${Math.round(d.p*100)}%`; else end(d.hit || null); };
    w.postMessage({list, x, rate, tune}); });
}
function checkScore(o) {
  const num = (a, n) => Array.isArray(a) && a.slice(0, n).every(Number.isFinite), ok = o?.type === 'mimikopi-score' && typeof o.id === 'string' && typeof o.title === 'string' && o.end > 0 && o.end < 5000 && Number.isInteger(o.key?.k) && Array.isArray(o.parts) && o.parts.length <= 5
    && [o.bars, o.marks, o.lead, o.chords, o.notes].every(Array.isArray) && o.notes.length < 20000 && o.notes.every(a => num(a, 4) && a[3] < o.parts.length) && o.chords.every(c => Number.isFinite(c[0]) && (c[1] == null || (Number.isInteger(c[1]) && Object.hasOwn(E.Q, c[2]))));
  if (!ok) throw new Error(); return o;
}
async function scoreIn(f) {
  if (!f) return; $('err').textContent = $('okmsg').textContent = ''; let o; try { o = checkScore(JSON.parse(await f.text())); } catch { $('err').textContent = 'このファイルは楽譜データとして読めませんでした。'; return; }
  const next = [...scores.filter(s => s.id !== o.id), o]; if (!store.set('mimi-scores', next)) { $('err').textContent = '端末の空きが足りず、楽譜データを保存できませんでした。最近の曲をいくつか消してください。'; return; }
  scores = next; for (const x of store.get('mimi') || []) { const r = store.get('mimi:' + x.id); if (r?.tried?.includes(o.id) && r.sc?.id !== o.id) { r.tried = r.tried.filter(y => y !== o.id); store.set('mimi:' + x.id, r); } }
  if (song) song.tried = song.tried.filter(y => y !== o.id);
  paintRecent(); if (song?.kind === 'file' && lastFile) { $('songs').close(); fileIn(lastFile); } else $('okmsg').textContent = `「${o.title}」の楽譜データを入れました。次に音源ファイルを開いてください。`;
}
// 楽譜の拍を、音源の時刻に置き換える
function fromScore(sh) {
  const T = b => Math.round(Align.at(song.sc, b)/G), n = T(sh.end) + 1, L = sh.parts.map(() => new Int16Array(n)); song.on = new Uint8Array(n);
  for (const [s, d, m, p] of sh.notes) { const a = T(s), b = Math.max(a+1, T(s+d)); L[p].fill(m, a, b); song.on[a] |= 1 << p; }
  song.notes = []; song.parts = []; for (let j = 0; j < n; j++) { const a = []; L.forEach((l, p) => l[j] && a.push([l[j], p])); a.sort((x, y) => x[0]-y[0]); song.notes.push(a.map(z => z[0])); song.parts.push(a.map(z => z[1])); }
  bars = sh.bars.map(b => T(b)*G); marks = sh.marks.map(([b, name]) => ({t: T(b)*G, name})); lead = sh.lead.map(([b, p]) => ({t: T(b)*G, p}));
  const o = []; sh.chords.forEach(([b, r, q, l], i) => { const s = T(b)*G, e = T(sh.chords[i+1]?.[0] ?? sh.end)*G, z = o.at(-1); if (z && z.r === (r ?? null) && (r == null || (z.q === q && (z.b ?? null) === (l ?? null)))) z.e = e; else o.push({s, e, r: r ?? null, q, b: l ?? undefined, c: 1}); });
  return o;
}
const last = (a, t) => { let r = null; for (const x of a) { if ((x.t ?? x) > t + .01) break; r = x; } return r; };

// 歌われている音の高さを調べる。和音は先に出しておき、終わりしだい鍵盤に反映する
const VER = 4, MIX = .6;   // VER を上げると、保存済みの曲も次に開いたとき調べ直す
function findNotes(me, x, rate, side = null) {
  return new Promise(done => {
    const say = m => { if (song !== me) return; $('sungmsg').textContent = m; }, end = () => { w.terminate(); if (wk === w) wk = null; done(); };
    wk?.terminate(); let w; try { w = wk = new Worker('sung-worker.js?v=9'); } catch { say('この環境では歌声の音を調べられません。'); return done(); }
    say('歌声の音を準備しています');
    w.onerror = e => { e.preventDefault(); say('歌声の音を調べられませんでした。'); end(); };
    w.onmessage = ({data: d}) => { if (song !== me) return end();
      if (d.p != null) say(`歌声の音を解析中 ${Math.round(d.p*100)}%`);
      else if (d.notes) { me.notes = d.notes; me.parts = d.parts; me.stereo = d.stereo; me.ver = VER; if (song === me) paintParts(); for (const i in me.frames) if (d.wide[i]) me.frames[i] = me.frames[i].map((v, k) => Math.round(v*(1-MIX) + d.chroma[i*24+k]*MIX)); if (song === me) rebuild(); say(''); save(); shown = -2; lit = null; end(); }
      else { say('歌声の音を調べられませんでした。和音の形を表示します。'); end(); } };
    w.postMessage({x, side, rate, dt: G, tune: me.tune || 0});
  });
}

// ---- 流れている音の解析 ----
async function startCap() {
  const me = song, md = navigator.mediaDevices; let st;
  const raw = {echoCancellation: false, noiseSuppression: false, autoGainControl: false};
  const C = window.AudioContext || window.webkitAudioContext, ctx = new C(); ctx.resume(); try { if (navigator.audioSession) navigator.audioSession.type = 'auto'; } catch {}
  try {
    st = await md.getUserMedia({audio: raw});
  } catch (e) { ctx.close(); $('capmsg').textContent = 'マイクを使えません。Claudeアプリの中では使えないので、Safariでこのページを開いてください。'; return; }
  if (song !== me || !src) { st.getTracks().forEach(t => t.stop()); ctx.close(); return; }
  if (!st.getAudioTracks().length) { st.getTracks().forEach(t => t.stop()); ctx.close(); $('capmsg').textContent = '音声が共有されませんでした。共有画面で「タブの音声も共有」をオンにしてください。'; return; }
  const node = ctx.createScriptProcessor(2048, 1, 1), inp = ctx.createMediaStreamSource(st), mute = ctx.createGain(); mute.gain.value = 0;
  const dec = E.makeDecimator(ctx.sampleRate), an = E.makeAnalyzer(dec.rate), buf = new Float32Array(an.N); let fill = 0, since = 0, last = null, lastAt = 0, dirty = 0;
  node.onaudioprocess = ev => {
    if (!cap || cap.node !== node) return;
    const y = dec.push(ev.inputBuffer.getChannelData(0)), t = src.time(), n = performance.now();
    let pk = 0; for (const v of y) pk = Math.max(pk, Math.abs(v)); cap.level = Math.max(pk, cap.level*.95);
    if (!src.playing() || (last != null && Math.abs(t - last - (n-lastAt)/1000) > .5)) { fill = 0; }
    last = t; lastAt = n; if (!src.playing()) return;
    const k = Math.min(y.length, an.N); buf.copyWithin(0, k); buf.set(y.subarray(y.length-k), an.N-k); fill += k; since += k;
    if (fill < an.N || since < dec.rate*.1) return; since = 0;
    const slot = Math.floor((t - an.N/2/dec.rate)/G); if (slot < 0) return;
    me.frames[slot] = an.frame(buf); cap.got++;
    if (n - dirty > 900) { dirty = n; rebuild(); }
  };
  inp.connect(node); node.connect(mute); mute.connect(ctx.destination);
  cap = {st, ctx, node, level: 0, got: 0}; loop = null; setRate(1);
  st.getTracks().forEach(t => t.onended = () => { if (cap?.st === st) stopCap(); });
  src.play();
  paintSong(); paintCtl();
}
function stopCap() {
  if (!cap) return; const c = cap; cap = null; c.node.onaudioprocess = null; c.st.getTracks().forEach(t => t.stop()); c.ctx.close();
  if (song?.kind === 'mic') src?.pause(); rebuild(); save(); paintSong(); paintCtl();
}

// ---- 和音の並びを組み立てる ----
function rebuild() {
  const sh = sheet(); bars = []; marks = []; lead = []; let a = sh ? fromScore(sh) : E.decode(song.frames);
  for (const d of edits()) { const o = []; for (const s of a) { if (s.e <= d.s + .01 || s.s >= d.e - .01) { o.push(s); continue; } if (s.s < d.s - .01) o.push({...s, e: d.s}); if (s.e > d.e + .01) o.push({...s, s: d.e}); } o.push({...d, c: 1}); a = o.sort((x, y) => x.s - y.s); }
  segs = a; key = sh ? sh.key : E.findKey(segs); shown = -2; paintLane();
}
const at = t => segs.findIndex(s => t >= s.s && t < s.e);
const now = () => src ? src.time() - song.off : 0;
const sung = i => { for (let j = i+1; j < segs.length; j++) if (segs[j].r != null) return segs[j]; return null; };
const roleOf = i => E.role(segs[i], key, sung(i));
const unsure = s => s.r != null && s.c < .35;
const label = s => E.chordName(s, tr, key) + (unsure(s) ? ' ？' : '');

const lab = s => deg ? E.degree(s, key) + (unsure(s) ? ' ？' : '') : label(s);

// ---- 描画 ----
function paintLane() {
  $('strip').replaceChildren(...segs.map((s, i) => { const b = el('button', {textContent: s.r == null ? '' : lab(s), onclick: () => jump(i)}); b.dataset.f = roleOf(i)?.f || ''; b.style.left = s.s*PX + 'px'; b.style.width = Math.max(4, (s.e-s.s)*PX - 3) + 'px'; if (s.r == null) b.setAttribute('aria-label', '和音なし'); return b; }));
  const chip = (s, i) => { const b = el('button', {textContent: lab(s), onclick: () => jump(i)}); b.dataset.f = roleOf(i)?.f || ''; b.dataset.i = i; return b; };
  $('chart').classList.toggle('bars', bars.length > 0);
  if (!bars.length) $('chart').replaceChildren(...segs.flatMap((s, i) => s.r == null ? [] : [chip(s, i)]));
  else { let i = 0; const end = segs.at(-1)?.e ?? 0, out = [];
    bars.forEach((t, n) => { const e = bars[n+1] ?? end, m = marks.findIndex(x => Math.abs(x.t-t) < .01), c = [];
      if (m >= 0) { const z = marks[m+1]?.t ?? end, k = bars.findIndex(b => b >= z - .01); out.push(el('h3', {}, el('span', {textContent: `${marks[m].name}　${n+1}〜${k < 0 ? bars.length : k}小節`}), el('button', {textContent: 'ここをループ', ariaLabel: marks[m].name + 'をループ', onclick: () => { loop = {a: t, b: z}; paintLoop(); src?.seek(t + .02); }}))); }
      while (i < segs.length && segs[i].s < e - .06) { if (segs[i].s >= t - .06) c.push(segs[i].r == null ? el('span', {textContent: '休', className: 'rest'}) : chip(segs[i], i)); i++; }
      out.push(el('div', {className: 'bar'}, el('small', {textContent: n+1}), ...(c.length && segs.some(s => Math.abs(s.s-t) < .06) ? c : [el('span', {textContent: '〃', className: 'rest'}), ...c]))); });
    $('chart').replaceChildren(...out); }
  if (!segs.length) $('chart').textContent = '解析すると、ここに曲全体の和音が並びます。';
  $('keyv').textContent = key ? `${E.pcName(key.k+tr, {...key, k: (key.k+tr+12)%12})}${key.mode === 'major' ? 'メジャー' : 'マイナー'}${sheet() ? '' : 'と推定'}` : '';
  shown = -2; paintLoop();
}
function paintLoop() {
  const on = s => loop && loop.b != null && s.s < loop.b - .05 && s.e > loop.a + .05;
  [...$('strip').children].forEach((b, i) => b.classList.toggle('in', !!on(segs[i])));
  [...$('chart').querySelectorAll('[data-i]')].forEach(b => b.classList.toggle('in', !!on(segs[b.dataset.i])));
  const f = t => `${Math.floor(t/60)}:${String(Math.floor(t%60)).padStart(2, '0')}`;
  $('lpv').textContent = !loop ? '' : loop.b == null ? `${f(loop.a)}から` : `${f(loop.a)}〜${f(loop.b)}`;
  $('lpoff').hidden = loop?.b == null; $('lpoff').textContent = `ループ中 ${$('lpv').textContent}（押すと解除）`;
}
function voicing(s) { const r = (s.r+tr+12)%12, b = s.b != null ? (s.b+tr+12)%12 : r; return E.Q[s.q].iv.map(i => (r+i)%12).map(p => b + (p-b+12)%12).sort((x, y) => x-y); }
// ---- 声部 ----
const ALL = [0,1,2,3,4], COL = ['#e0006c','#f07800','#0a9150','#0077e6','#6a2be0','#8a8494'];
const PNAME = () => sheet() ? sheet().parts : song?.stereo ? ['主旋律','コーラス上','コーラス中','コーラス下','ベース'] : ['声1（高）','声2','声3','声4','ベース'];
let actx = null, sel = new Set(ALL), out = 'orig', lines = null, synth = null;
function paintParts() {
  const ps = song?.parts, have = ps ? ALL.filter(p => ps.some(a => a.includes(p))) : [];
  $('partbox').hidden = !ps; lines = ps && buildLines();
  $('parts').classList.toggle('some', sel.size < 5);
  $('parts').replaceChildren(...have.map(p => { const b = el('button', {onclick: () => choose(p)}, el('span', {}, el('i'), el('em', {textContent: PNAME()[p]})), el('strong'), el('small')); b.querySelector('i').style.background = COL[p]; b.dataset.p = p; b.setAttribute('aria-pressed', sel.has(p)); return b; }));
  $('pAll').setAttribute('aria-pressed', sel.size === 5); $('kkey').textContent = '白い点は、和音の外の音。' + (lead.length ? '★は主旋律。' : '') + (ps ? 'パートを押すと、その声だけ鳴ります。' : '');
  for (const [id, v] of [['oOrig','orig'],['oSyn','syn'],['oBoth','both']]) $(id).setAttribute('aria-pressed', out === v);
  src?.mute?.(out === 'syn' && !!ps && !cap); lit = null;
}
// 全部のときに押すとその声だけになる。続けて押すと、足したり外したりできる
function choose(p) { if (sel.size === 5) { sel = new Set([p]); if (out === 'orig') out = 'syn'; } else { sel.has(p) ? sel.delete(p) : sel.add(p); if (!sel.size) sel = new Set(ALL); } startSynth(); paintParts(); }
// 声部ごとの音の並び。聴きやすいよう、短い途切れ（3区間まで）は前の音を伸ばしてつなぐ
function buildLines() {
  return ALL.map(p => { const l = song.notes.map((a, t) => { const i = song.parts[t].indexOf(p); return i < 0 ? 0 : a[i]; });
    if (!sheet()) for (let t = 1; t < l.length; t++) if (!l[t] && l[t-1]) { let e = t; while (e < l.length && !l[e] && e-t < 4) e++; if (l[e] && e-t <= 3) l.fill(l[t-1], t, e); else t = e; }
    return l; });
}
// 電子音: 声部ごとに1つの発振器を持ち、再生位置に合わせて高さと強さを変える。速度変更・ループ・移動にもそのまま追従する
// iPhoneでは、画面のロック・着信・別アプリの音などで音の出口が止まり、自動では戻らないことがある。
// 止まっていたら、次に画面に触れたときに作り直す（音の出口は、操作の中でしか開けない）
const hush = m => { if ($('mutemsg').textContent !== m) $('mutemsg').textContent = m; };
const beat = {c: 0, a: 0, ct: -1, at: -1}, dead = c => !!c && (c.state !== 'running' || performance.now() - beat.c > 700);
function session() { try { if (navigator.audioSession && !cap) navigator.audioSession.type = 'playback'; } catch {} }
function heal() {
  if (cap) return; session(); if (actx && (actx.state !== 'running' || (actx.currentTime === beat.r && performance.now() - beat.rn > 500))) { actx.close().catch(() => {}); actx = null; }
  if (actx && actx.currentTime !== beat.r) { beat.r = actx.currentTime; beat.rn = performance.now(); }
  if (synth && dead(synth.c)) { const old = synth; synth = null; old.c.close().catch(() => {}); if (out !== 'orig') startSynth(); }
}
// 再生中なのに音の時計が進んでいないかを見張る
function watchSound() {
  const n = performance.now(), on = src?.playing() && !cap, ct = synth?.c.currentTime ?? 0, at = src?.time() ?? 0;
  if (ct !== beat.ct || !synth) { beat.ct = ct; beat.c = n; } if (at !== beat.at || !on) { beat.at = at; beat.a = n; }
  if (!on) return; if (out !== 'orig' && lines && synth && dead(synth.c)) { synth.c.resume().catch(() => {}); if (n - beat.c > 700) hush('電子音が止まっています。画面のどこかに触れると戻ります。'); }
  else if (at > 0 && n - beat.a > 4000) { beat.a = n; src.reload?.(); hush('音源を読み直しています。'); }
  else hush(out === 'syn' && lines && sel.size < 5 && !ALL.some(p => sel.has(p) && lines[p].slice(Math.max(0, Math.floor(at/G)-4), Math.floor(at/G)+5).some(Boolean)) ? (sheet() ? '選んだパートは、ここでは休みです。' : '選んだパートの確かな音が、ここではありません。') : '');
}
function startSynth() {
  if (!synth) { session(); beat.c = performance.now();
    const c = new (window.AudioContext || window.webkitAudioContext)(), w = c.createPeriodicWave(new Float32Array(8), new Float32Array([0,1,.55,.35,.2,.12,.08,.05])), m = c.createDynamicsCompressor(); m.connect(c.destination);
    synth = {c, v: ALL.map(p => { const o = c.createOscillator(), g = c.createGain(); o.setPeriodicWave(w); g.gain.value = 0; o.connect(g).connect(m); o.start(); return {o, g, m: 0}; })}; }
  synth.c.resume().catch(() => {});
}
function driveSynth(t) {
  if (!synth) return; const on = out !== 'orig' && lines && src?.playing() && !cap, j = Math.floor(t/G), n = synth.c.currentTime;
  synth.v.forEach((v, p) => { const m = on && sel.has(p) && lines[p][j] || 0, hz = m && 440*2**((m + (out === 'syn' ? tr : song.tune || 0) - 69)/12);
    const hit = m && m === v.m && j !== v.j && song.on?.[j] >> p & 1; v.j = j;   // 同じ高さの歌い直しは、一瞬弱めて区切る
    if (hit || m !== v.m) v.g.gain.cancelScheduledValues(n);
    if (hit) { v.g.gain.setTargetAtTime(.02, n, .008); v.g.gain.setTargetAtTime(p === 4 ? .26 : .18, n + .035, .015); }
    if (m === v.m && hz === v.hz) return;
    if (m) { v.o.frequency.setTargetAtTime(hz, n, v.m ? .008 : .0005); v.g.gain.setTargetAtTime(p === 4 ? .26 : .18, n, .015); } else v.g.gain.setTargetAtTime(0, n, .03);
    v.m = m; v.hz = hz; });
}

// いま歌われている音（MIDI番号）。止めているときは、和音の切り替わりの濁りを避けて少し内側を見る
function sungNow() {
  if (!song?.notes) return null; const t = now(); let j = Math.floor(t/G);
  if (!src?.playing() && !sheet()) { const s = segs[at(t)]; if (s && s.e - s.s > 3*G) j = Math.max(j, Math.round(s.s/G) + 2); }
  return (song.notes[j] || []).map((m, i) => ({m, p: song.parts?.[j]?.[i] ?? 5}));
}
const heard = n => n && n.filter(x => sel.size === 5 || sel.has(x.p));
const midiName = m => E.pcName(m%12, key && {...key, k: (key.k+tr+12)%12}) + (Math.floor(m/12) - 1);
// 曲で使われる音域に合わせて鍵盤の幅を決める
function span() { if (view === 'chord' || !song?.notes) return [48, 72]; let a = 127, b = 0; for (const n of song.notes) for (const m of n) { a = Math.min(a, m); b = Math.max(b, m); } if (!b) return [48, 72]; a = Math.floor((a+tr)/12)*12; b = Math.ceil((b+tr+1)/12)*12; return b - a < 36 ? [b > 72 ? b-36 : a, b > 72 ? b : a+36] : [a, b]; }
function keysSVG(s, notes) {
  const [A, B] = span(), W = [0,2,4,5,7,9,11], inChord = s ? E.Q[s.q].iv.map(i => (s.r+tr+i+12)%12) : [], n7 = (B-A)/12*7, w = 336/n7;
  const on = new Map(notes ? notes.map(x => [x.m+tr, song.parts ? COL[x.p] : '#5b2be0']) : s ? voicing(s).map(n => [n+48, '#5b2be0']) : []), off = m => notes && s && !inChord.includes(m%12); let wh = '', bl = '', x = 0;
  for (let m = A; m < B; m++) { const hit = on.has(m);
    if (W.includes(m%12)) { wh += `<rect x="${x*w+.5}" y="1" width="${w-1}" height="88" rx="2" fill="${hit ? on.get(m) : '#fff'}" stroke="#17121f"/>` + (hit && off(m) ? `<circle cx="${x*w+w/2}" cy="78" r="3" fill="#fff"/>` : ''); if (m%12 === 0) wh += `<text x="${x*w+1}" y="104" font-size="13" font-weight="700" fill="currentColor">C${m/12-1}</text>`; x++; }
    else bl += `<rect x="${x*w-w*.31}" y="1" width="${w*.62}" height="54" rx="1.5" fill="${hit ? on.get(m) : '#17121f'}" stroke="${hit ? '#fff' : '#17121f'}"/>` + (hit && off(m) ? `<circle cx="${x*w}" cy="44" r="2.5" fill="#fff"/>` : ''); }
  return `<svg viewBox="0 0 336 108" role="img" aria-label="ピアノの鍵盤">${wh}${bl}</svg>`;
}
function paintKeys() {
  const i = at(now()), s = segs[i]?.r != null ? segs[i] : null, all = sungNow(), n = view === 'sung' ? heard(all) : null, ld = last(lead, now())?.p, k = [i, all && all.map(x => x.m+'.'+x.p), tr, view, ld, !!song?.notes].join('|');
  if (k === lit) return; lit = k; $('keys').innerHTML = keysSVG(s, n);
  for (const b of $('parts').children) { const p = +b.dataset.p, x = all?.find(z => z.p === p), r = x && s ? E.member(x.m, s) : ''; b.children[1].textContent = x ? midiName(x.m+tr) : '–'; b.children[2].textContent = r; b.classList.toggle('out', r === '和音外'); b.querySelector('em').textContent = PNAME()[p] + (p === ld ? '★' : ''); }
  $('sung').textContent = all || wk ? '' : '歌声の音は、音源ファイルを解析すると出ます。今は和音の形です。';
}
function gtrSVG(s) {
  const g = s ? E.guitar((s.r+tr+12)%12, s.q) : null, fr = g ? g.filter(x => x > 0) : [], lo = fr.length && Math.max(...fr) > 4 ? Math.min(...fr) : 1; let o = '';
  for (let i = 0; i < 5; i++) o += `<path d="M18 ${24+i*22}H108" stroke="currentColor" stroke-width="${i === 0 && lo === 1 ? 5 : 1.4}"/>`;
  for (let i = 0; i < 6; i++) o += `<path d="M${18+i*18} 24V112" stroke="currentColor" stroke-width="1.4"/>`;
  g?.forEach((f, i) => { const x = 18+i*18; o += f < 0 ? `<path d="M${x-4} 8l8 8m0-8l-8 8" stroke="currentColor" stroke-width="2"/>` : f === 0 ? `<circle cx="${x}" cy="12" r="4.5" fill="none" stroke="currentColor" stroke-width="2"/>` : `<circle cx="${x}" cy="${13+(f-lo+1)*22}" r="7.5" fill="currentColor"/>`; });
  if (lo > 1) o += `<text x="2" y="40" font-size="13" font-weight="700" fill="currentColor">${lo}</text>`;
  return `<svg viewBox="0 0 120 118" role="img" aria-label="ギターの押さえ方">${o}</svg>`;
}
const KANA = {C:'ド',D:'レ',E:'ミ',F:'ファ',G:'ソ',A:'ラ',B:'シ'}, tkey = () => key && {...key, k: (key.k+tr+12)%12}, kana = m => { const n = E.pcName(m%12, tkey()); return KANA[n[0]] + n.slice(1); };
function paintNow(i) {
  const s = segs[i]?.r != null ? segs[i] : null, r = s && roleOf(i), n = sung(i);
  $('now').dataset.f = r?.f || ''; $('say').textContent = r ? r.say : '';
  const nm = s ? label(s) : '–'; $('chord').textContent = nm; $('chord').classList.toggle('long', nm.length > 4); $('chord').classList.toggle('xl', nm.length > 8); $('deg').textContent = s ? E.degree(s, key) : '';
  $('notes').textContent = s ? E.Q[s.q].iv.map(v => kana(s.r+tr+v+12)).join('・') : ''; $('nextl').textContent = n ? '次は ' + E.chordName(n, tr, key) : ''; $('move').textContent = s && n ? E.flow(s, n, key, sung(segs.indexOf(n))) : '';
  $('gtr').innerHTML = gtrSVG(s);
  $('chart').querySelector('.on')?.classList.remove('on'); $('chart').querySelector(`[data-i="${i}"]`)?.classList.add('on');
}
function paintSong() {
  const has = segs.length > 0, k = song.kind;
  $('title').textContent = song.title; $('capbar').hidden = (k === 'demo' || k === 'file') && !cap; $('capbtns').hidden = !!cap; $('capStop').hidden = !cap;
  $('capmsg').textContent = cap ? '' : has ? '続きや抜けた所は、もう一度流すと埋まります。' : '別の端末で曲を流し、この端末を近づけてください。';
  $('from').textContent = sheet() ? '楽譜どおり' : song.kind === 'file' && song.tried.length ? '推定（合う楽譜なし）' : ''; document.body.dataset.k = k;
}
function paintView() { $('vSung').setAttribute('aria-pressed', view === 'sung'); $('vChord').setAttribute('aria-pressed', view === 'chord'); $('dName').setAttribute('aria-pressed', !deg); $('dDeg').setAttribute('aria-pressed', deg); lit = null; }
function paintCtl() {
  [...$('rates').children].forEach(b => { b.setAttribute('aria-pressed', +b.dataset.r === rate); b.disabled = !!cap; });
  for (const i of ['lpOne','lpA','lpB','lpX']) $(i).disabled = !!cap;
  $('trv').textContent = tr > 0 ? '+' + tr : tr; const capo = ((-tr)%12+12)%12;
  $('trn').textContent = tr === 0 ? '和音の表示だけが変わります' : capo <= 7 ? `ギターはカポ${capo}で原曲と同じ高さ` : '音は原曲の高さのままです';
}
function paintRecent() {
  const l = (store.get('mimi') || []).filter(x => x.kind !== 'yt');
  $('recent').replaceChildren(...l.map(x => el('div', {}, el('button', {textContent: x.title, onclick: () => reopen(x)}), el('button', {textContent: '消す', ariaLabel: x.title + 'を消す', onclick: () => { store.del('mimi:' + x.id); files.del(x.id); store.set('mimi', (store.get('mimi') || []).filter(y => y.id !== x.id)); paintRecent(); }}))));
  if (!l.length) $('recent').textContent = 'まだありません。';
  $('scores').replaceChildren(...scores.map(s => el('div', {}, el('span', {textContent: s.title}), el('button', {textContent: '消す', ariaLabel: s.title + 'の楽譜データを消す', onclick: () => { scores = scores.filter(y => y.id !== s.id); store.set('mimi-scores', scores); if (song?.sc?.id === s.id) { song.notes = song.parts = song.on = null; rebuild(); paintParts(); paintSong(); if (lastFile) fileIn(lastFile); } paintRecent(); }}))));
}
// 音源ファイルは新しい順に10曲まで端末に残し、選び直さずに開けるようにする
const files = {
  db: () => new Promise((ok, no) => { setTimeout(no, 2000);   // 応答しない端末では、あきらめて先へ進む
    const r = indexedDB.open('mimi', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => ok(r.result); r.onerror = no; }),
  async run(mode, f) { const d = await files.db(); try { return await new Promise((ok, no) => { const t = d.transaction('files', mode), q = f(t.objectStore('files')); t.oncomplete = () => ok(q.result); t.onerror = t.onabort = no; }); } finally { d.close(); } },
  async put(id, f) { let l = (store.get('mimi-files') || []).filter(x => x !== id), had = (store.get('mimi-files') || []).includes(id); l.unshift(id); for (const x of l.splice(10)) await files.del(x); store.set('mimi-files', l); if (had) return; try { const buf = await f.arrayBuffer(); await files.run('readwrite', s => s.put({name: f.name, type: f.type, buf}, id)); } catch { store.set('mimi-files', (store.get('mimi-files') || []).filter(x => x !== id)); } },
  async get(id) { try { const r = await files.run('readonly', s => s.get(id)); return r ? new File([r.buf], r.name, {type: r.type}) : null; } catch { return null; } },
  async del(id) { store.set('mimi-files', (store.get('mimi-files') || []).filter(x => x !== id)); try { await files.run('readwrite', s => s.delete(id)); } catch {} },
};
async function reopen(x) { if (x.kind === 'file') { const f = await files.get(x.id); if (f) return fileIn(f); } if (x.kind === 'mic') open({id: x.id, kind: 'mic', title: x.title}, async () => clockSrc()); else { $('okmsg').textContent = `「${x.title}」の音源ファイルをもう一度選んでください。直した内容は残っています。`; pick(); } }

// ---- 操作 ----
function jump(i) { if (!src || !segs[i]) return; if (loop?.b != null && (segs[i].s < loop.a - .05 || segs[i].s >= loop.b)) { loop = null; paintLoop(); } src.seek(Math.max(0, segs[i].s + song.off + .02)); }
function setRate(r) { rate = r; src?.rate(r); paintCtl(); }
function pick() { $('file').value = ''; $('file').click(); }
const cur = () => { const i = at(now()); return i >= 0 ? i : segs.findIndex(s => s.s > now()); };
$('play').onclick = () => { if (!src) return; hush(''); beat.a = performance.now(); if (out !== 'orig' && lines) startSynth(); src.playing() ? src.pause() : src.play(); };
$('back').onclick = () => { const i = cur(); let j = i < 0 ? segs.length-1 : now() - segs[i].s > .8 ? i : i-1; while (j > 0 && segs[j].r == null) j--; jump(Math.max(0, j)); };
$('fwd').onclick = () => { let j = cur() + 1; while (j < segs.length-1 && segs[j].r == null) j++; jump(j); };
$('lpOne').onclick = () => { const s = segs[cur()]; if (s) { loop = {a: s.s, b: s.e}; paintLoop(); } };
$('lpA').onclick = () => { const s = segs[cur()], a = s ? s.s : now(); loop = {a, b: loop?.b > a ? loop.b : null}; paintLoop(); };
$('lpB').onclick = () => { const s = segs[cur()], b = s ? s.e : now(); loop = {a: loop && loop.a < b ? loop.a : 0, b}; paintLoop(); };
$('lpoff').onclick = $('lpX').onclick = () => { loop = null; paintLoop(); };
$('rates').append(...[.5,.75,.9,1].map(r => { const b = el('button', {textContent: r === 1 ? '等速' : r + '倍', onclick: () => setRate(r)}); b.dataset.r = r; return b; }));
const shift = d => { tr = clamp(tr+d, -11, 11); paintLane(); paintCtl(); }; $('trD').onclick = () => shift(-1); $('trU').onclick = () => shift(1);
$('ring').onclick = () => { session(); const s = segs[cur()], sn = view === 'sung' ? heard(sungNow()) : null, ns = sn?.length ? sn.map(x => x.m+tr) : s && s.r != null ? voicing(s).map(n => n+48) : []; if (!ns.length) return; actx ||= new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); const t = actx.currentTime + .02;
  ns.forEach(n => { const o = actx.createOscillator(), g = actx.createGain(); o.type = 'triangle'; o.frequency.value = 440*2**((n-69)/12); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.16, t+.02); g.gain.exponentialRampToValueAtTime(.001, t+1.6); o.connect(g).connect(actx.destination); o.start(t); o.stop(t+1.7); }); };
for (const [id, v] of [['oOrig','orig'],['oSyn','syn'],['oBoth','both']]) $(id).onclick = () => { out = v; if (v !== 'orig') startSynth(); paintParts(); };
for (const [id, v] of [['vSung', 'sung'], ['vChord', 'chord']]) $(id).onclick = () => { view = v; store.set('mimi-view', v); paintView(); };
$('pAll').onclick = () => { sel = new Set(ALL); paintParts(); };
for (const [id, v] of [['dName', false], ['dDeg', true]]) $(id).onclick = () => { deg = v; store.set('mimi-deg', v); paintView(); paintLane(); };
$('pickScore').onclick = () => { $('scoref').value = ''; $('scoref').click(); }; $('scoref').onchange = e => scoreIn(e.target.files[0]);
$('openSongs').onclick = () => ask(); $('demo').onclick = () => openDemo();
$('pickFile').onclick = pick; $('file').onchange = e => { const f = e.target.files[0]; /\.json$/i.test(f?.name) ? scoreIn(f) : fileIn(f); };
$('listen').onclick = () => { const d = new Date(); open({id: 'm-' + d.getTime(), kind: 'mic', title: `マイクで聴いた曲 ${d.getMonth()+1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`}, async () => clockSrc()); };
$('capMic').onclick = startCap; $('capStop').onclick = stopCap;
document.querySelectorAll('.close').forEach(b => b.onclick = () => b.closest('dialog').close());
addEventListener('keydown', e => { if (e.target.closest('input,button,dialog')) return; if (e.key === ' ') { e.preventDefault(); $('play').click(); } if (e.key === 'ArrowLeft') $('back').click(); if (e.key === 'ArrowRight') $('fwd').click(); });
{ let x0 = null, t0, moved; const L = $('lane');   // 帯を左右に引いて移動
  L.onpointerdown = e => { if (!src || cap) return; x0 = e.clientX; t0 = src.time(); moved = false; };
  L.onpointermove = e => { if (x0 == null) return; if (Math.abs(e.clientX-x0) > 6) { if (!moved) { moved = true; L.setPointerCapture(e.pointerId); } src.seek(Math.max(0, t0 - (e.clientX-x0)/PX)); } };
  L.onpointerup = L.onpointercancel = () => { x0 = null; };
  L.addEventListener('click', e => { if (moved) { e.stopPropagation(); moved = false; } }, true); }

// ---- 直す ----
let ed = -1;
function openEdit(i) { const s = segs[i]; if (!s) return; ed = i; $('edt').textContent = s.r == null ? '和音を入れる' : E.chordName(s, tr, key) + ' を直す';
  const r = s.r ?? 0, q = s.q ?? '', put = o => commit({s: s.s, e: s.e, r, q, b: s.b, ...o});
  const btn = (t, on, f) => { const b = el('button', {textContent: t, onclick: f}); b.setAttribute('aria-pressed', !!on); return b; };
  $('edr').replaceChildren(...E.NAMES.map((_, n) => btn(E.pcName(n+tr, key && {...key, k: (key.k+tr+12)%12}), s.r === n, () => put({r: n, b: undefined}))), btn('なし', s.r == null, () => put({r: null, b: undefined})));
  $('edq').replaceChildren(...[...E.KINDS, ...(s.r != null && !E.KINDS.includes(q) ? [q] : [])].map(n => btn(n || 'メジャー', s.r != null && q === n, () => put({q: n, b: undefined}))));
  $('edb').replaceChildren(...(s.r == null ? [] : [...new Set([...E.Q[q].iv.map(v => (r+v)%12), ...(s.b != null ? [s.b] : [])])].map(p => { return btn(E.pcName(p+tr, key && {...key, k: (key.k+tr+12)%12}), (s.b ?? r) === p, () => put({b: p === r ? undefined : p})); })));
  $('edJ').disabled = $('edE').disabled = i === 0; $('edL').disabled = i === 0 || s.e - s.s < .3; $('edU').disabled = !edits().length;
  const t = now(); $('edS').disabled = !(t > s.s + .2 && t < s.e - .2); if (!$('edit').open) $('edit').showModal(); }
function commit(...d) { const mid = (d[0].s + d[0].e)/2; edits().push(...d.map((x, i) => ({...x, n: d.length}))); rebuild(); save(); openEdit(at(mid)); }
const body = s => ({s: s.s, e: s.e, r: s.r, q: s.q, b: s.b});
$('fix').onclick = () => { src?.pause(); openEdit(cur()); };
$('edJ').onclick = () => { const s = segs[ed], p = segs[ed-1]; commit({...body(p), e: s.e}); };
$('edE').onclick = () => { const s = segs[ed]; commit({...body(s), s: Math.max(segs[ed-1].s + G, s.s - G)}); };
$('edL').onclick = () => { const s = segs[ed], p = segs[ed-1]; commit({...body(s), s: s.s + G}, {...body(p), e: s.s + G}); };
$('edS').onclick = () => { const s = segs[ed], t = Math.round(now()/G)*G; commit({...body(s), s: t}, {...body(s), e: t}); };
$('edU').onclick = () => { const l = edits().at(-1), mid = (l.s+l.e)/2; edits().splice(-(l.n || 1)); rebuild(); save(); const i = at(mid); i >= 0 ? openEdit(i) : $('edit').close(); };

// ---- 書き出しと受け渡し（音は含めず、和音の並びだけ） ----
const say = m => { $('cpv').textContent = m; setTimeout(() => $('cpv').textContent = '', 4000); };
const copy = (t, m) => navigator.clipboard.writeText(t).then(() => say(m), () => say('コピーできませんでした。'));
$('copy').onclick = () => copy(song.title + '\n' + segs.filter(s => s.r != null).map(s => label(s)).join(' | '), 'コピーしました。');
// ---- 見本: 合成した4声のハミング。表示される和音は、この音を実際に解析した結果 ----
async function openDemo() {
  await open({id: 'demo', kind: 'demo', title: '見本：合成した4声のハミング'}, async () => {
    await new Promise(r => setTimeout(r, 30));
    const V = [[41,57,60,65],[40,55,60,67],[38,57,62,65],[45,57,60,64],[46,58,62,65],[45,60,65,69],[43,58,62,65],[48,58,64,67],[41,57,60,69],[45,61,64,67],[50,57,65,69],[41,57,63,72],[46,58,65,70],[46,58,61,65],[48,58,64,67],[41,57,60,65]];
    const fs = 24000, x = E.synth(V.map((v, i) => ({v, d: i === 15 ? 3 : 1.8})), fs, {cents: -12, vib: .12, spread: 8}), w = new DataView(new ArrayBuffer(44 + x.length*2));
    const str = (o, s) => [...s].forEach((c, i) => w.setUint8(o+i, c.charCodeAt(0)));
    str(0, 'RIFF'); w.setUint32(4, 36+x.length*2, true); str(8, 'WAVEfmt '); w.setUint32(16, 16, true); w.setUint16(20, 1, true); w.setUint16(22, 1, true); w.setUint32(24, fs, true); w.setUint32(28, fs*2, true); w.setUint16(32, 2, true); w.setUint16(34, 16, true); str(36, 'data'); w.setUint32(40, x.length*2, true);
    for (let i = 0; i < x.length; i++) w.setInt16(44+i*2, clamp(x[i]*1.3, -1, 1)*32767, true);
    const me = song, r = await E.analyzeAll(x, fs); if (song === me) { me.frames = r.frames; me.tune = r.tuning; rebuild(); findNotes(me, x, fs); }
    return audioSrc(new Blob([w], {type: 'audio/wav'}));
  });
}

// ---- 毎フレーム ----
function tick() {
  requestAnimationFrame(tick); if (!song) return;
  const t = now();
  if (src && loop?.b != null && src.playing() && (t >= loop.b - .03 || t < loop.a - .4)) src.seek(loop.a + song.off + .01);
  $('strip').style.transform = `translateX(${-t*PX}px)`;
  let i = at(t); if (i < 0 && cap && segs.length && t > segs.at(-1).e && t - segs.at(-1).e < 2) i = segs.length-1;   // 解析中は直近の和音を出し続ける
  if (i !== shown) { shown = i; paintNow(i); }
  paintKeys(); watchSound(); driveSynth(t);
  const q = bars.length ? last(bars, t) : null, ps = q == null ? '' : `${last(marks, t)?.name || ''} ${bars.indexOf(q)+1}/${bars.length}小節`; if ($('pos').textContent !== ps) $('pos').textContent = ps;
  const p = src?.playing() ? '止める' : '再生'; if ($('play').textContent !== p) $('play').textContent = p;
  if (cap) { const m = !src.playing() ? '「再生」を押すと聴き取りを始めます。' : cap.level < .003 ? '音が届いていません。音量を上げるか、端末を近づけてください。' : '聴き取り中。和音は約1秒遅れて出ます。'; if ($('capmsg').textContent !== m) $('capmsg').textContent = m; }
}
addEventListener('pagehide', save);
for (const e of ['touchend', 'click', 'keydown']) addEventListener(e, heal, true);
window.app = {get segs() { return segs; }, get key() { return key; }, get song() { return song; }};
// 前回の曲が端末に残っていれば、それを開く。前回の自動読み込みが途中で落ちていたら、繰り返さないよう見本から始める
{ const l = (store.get('mimi') || [])[0], fell = store.get('mimi-boot');
  if (!fell && l?.kind === 'file' && (store.get('mimi-files') || []).includes(l.id)) { store.set('mimi-boot', 1); files.get(l.id).then(f => f && !song ? fileIn(f) : song || openDemo()).catch(() => song || openDemo()).finally(() => store.del('mimi-boot')); }
  else { store.del('mimi-boot'); openDemo(); } }
paintCtl(); paintView(); tick();
}
