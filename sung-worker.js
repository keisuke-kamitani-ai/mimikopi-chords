// 画面を止めないよう、歌声の音の推定を別の処理で行う
importScripts('vendor/tf.min.js', 'vendor/tf-backend-wasm.min.js', 'engine.js?v=9', 'sung.js?v=9', 'parts.js?v=9');
onmessage = async ({data: {x, side, rate, dt, tune}}) => {
  try {
    tf.wasm.setWasmPaths(new URL('vendor/', location.href).href);
    if (!await tf.setBackend('wasm')) throw new Error('wasm');
    const url = new URL('vendor/model.json', location.href).href, n = side ? 2 : 1;
    const act = await Sung.activity(tf, url, x, rate, dt, p => postMessage({p: p/n}), tune);
    // ステレオなら左右の差も調べる。真ん中の主旋律に隠れた、左右に振られたコーラスが拾いやすくなる
    if (side) { const s = await Sung.activity(tf, url, side, rate, dt, p => postMessage({p: .5 + p/2}), tune); for (let i = 0; i < act.length; i++) act[i] = Math.max(act[i], s[i]); }
    const wide = Sung.pick(act, Sung.WIDE), notes = Sung.pick(act, Sung.SURE);
    const P = Parts.run(notes, Sung.resample(x, rate), side && Sung.resample(side, rate), 22050, dt, tune, Engine.makeFFT);
    postMessage({notes, parts: P.parts, stereo: P.stereo, wide: wide.map(a => a.length), chroma: Sung.chroma(act, wide)});
  } catch (e) { postMessage({error: String(e?.message || e)}); }
};
