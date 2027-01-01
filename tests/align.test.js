// 合成した曲で、正しい楽譜は合い、別の楽譜は合わないことを確かめる
const E = require('../engine.js'), A = require('../align.js');
const make = (roots, bpb = 2) => ({type: 'mimikopi-score', id: 't', title: '例', key: {k: 0, mode: 'major'}, parts: ['上','中','下','ベース'], end: roots.length*bpb, bars: roots.map((_, i) => i*bpb), marks: [[0, 'A']], lead: [[0, 0]],
  chords: roots.map((r, i) => [i*bpb, r, [2,4,9].includes(r) ? 'm' : '', null]), notes: roots.flatMap((r, i) => voice(r).map((m, p) => [i*bpb, bpb, m, 3-p]))});
const voice = r => [40 + (r+8)%12, ...[0, [2,4,9].includes(r) ? 3 : 4, 7].map(k => 55 + (r+k+5)%12)];
const song = [0,9,5,7,0,4,5,7,9,2,7,0,5,0,2,7,0,9,2,7,4,9,5,7,0,5,7,0], other = [5,7,4,9,2,7,0,0,5,4,2,7,9,9,5,5,0,2,5,7,4,4,9,2,7,7,0,5];
const sec = 1.5, rate = 22050, y = E.synth(song.map(r => ({v: voice(r), d: sec})), rate, {}), x = new Float32Array(y.length + rate*4); x.set(y, rate*3);   // 前に3秒の無音
const ok = A.match(make(song), x, rate, 0, E.makeFFT), ng = A.match(make(other), x, rate, 0, E.makeFFT), err = Math.max(...song.map((_, i) => Math.abs(A.at(ok, i*2) - (3 + i*sec))).slice(1));
console.log('match', ok.cost.toFixed(3), ok.back.toFixed(3), 'mismatch', ng.cost.toFixed(3), ng.back?.toFixed(3), 'max time error', err.toFixed(3));
if (!(ok.ok && !ng.ok && err < .25)) { console.log('FAIL'); process.exit(1); }
