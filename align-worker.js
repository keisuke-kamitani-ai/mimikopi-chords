// 端末に入っている楽譜データと音源を合わせ、いちばん合うものを返す
importScripts('engine.js?v=7', 'align.js?v=7');
onmessage = ({data: {list, x, rate, tune}}) => {
  let hit = null;
  list.forEach((s, i) => { const r = Align.match(s, x, rate, tune, Engine.makeFFT, p => postMessage({p: (i+p)/list.length})); if (r.ok && (!hit || r.cost < hit.cost)) hit = {id: s.id, cost: r.cost, time: r.time, step: r.step}; });
  postMessage({hit});
};
