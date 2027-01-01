// 画面を止めないよう、歌声の音の推定を別の処理で行う
importScripts('vendor/tf.min.js', 'vendor/tf-backend-wasm.min.js', 'sung.js?v=2');
onmessage = async ({data: {x, rate, dt, tune}}) => {
  try {
    tf.wasm.setWasmPaths(new URL('vendor/', location.href).href);
    if (!await tf.setBackend('wasm')) throw new Error('wasm');
    const act = await Sung.activity(tf, new URL('vendor/model.json', location.href).href, x, rate, dt, p => postMessage({p}), tune);
    postMessage({notes: Sung.pick(act)});
  } catch (e) { postMessage({error: String(e?.message || e)}); }
};
