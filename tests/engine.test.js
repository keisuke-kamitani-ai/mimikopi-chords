const E=require('../engine.js');
// guitar shapes
const tun=[40,45,50,55,59,64];let bad=0;
for(let r=0;r<12;r++)for(const q in E.Q){const g=E.guitar(r,q),set=new Set(E.Q[q].iv.map(i=>(r+i)%12)),got=g.map((f,i)=>f<0?null:(tun[i]+f)%12).filter(x=>x!=null);
 const must=E.Q[q].iv.filter(i=>i!==7).map(i=>(r+i)%12);
 if(got.some(x=>!set.has(x))||must.some(x=>!got.includes(x))||got[0]!==r||Math.max(...g)>14){bad++;console.log('BAD',r,q,g)}}
console.log('guitar bad',bad);
let sd=+process.argv[2]||5;const rnd=()=>(sd=(sd*16807)%2147483647)/2147483647,pick=a=>a[Math.floor(rnd()*a.length)];
const qs=['','','','m','m','m','7','m7','maj7','sus4','dim','m7♭5'];
function voicing(r,q,inv){const iv=E.Q[q].iv,bassIv=inv?iv[1]:0;let b=40+((r+bassIv-40)%12+12)%12;const v=[b];let lo=b+5;
 const order=[...iv];if(iv.length===3)order.push(iv[0]);
 let m=Math.max(lo,52);for(const i of order.sort(()=>rnd()-.5)){let p=m+(((r+i-m)%12)+12)%12;v.push(p);m=p+1;if(m>72)m=55}return v}
(async()=>{for(const [name,o] of Object.entries({clean:{},cents35:{cents:35,drift:-1},noisy:{noise:.12,cents:-20},wide:{spread:30,vib:.45,noise:.03,vowel:0}})){
 let ok=0,root=0,tri=0,inv=0,invOk=0,tot=0,flagBad=0,nBad=0,flagOk=0,nOk=0;
 for(let s=0;s<3;s++){const ch=[];let last=-1;for(let i=0;i<24;i++){let r;do r=Math.floor(rnd()*12);while(r===last);last=r;const q=pick(qs),iv=rnd()<.2&&E.Q[q].iv.length===3&&q!=='sus4'&&q!=='dim';ch.push({r,q,iv,d:1+rnd()*1.2,v:voicing(r,q,iv)})}
 const fs=24000,x=E.synth(ch,fs,{...o,seed:s+11});const {frames}=await E.analyzeAll(x,fs);const segs=E.decode(frames);
 let t=0;for(const c of ch){for(let u=t+.05;u<t+c.d;u+=.1){tot++;const g=segs.find(z=>u>=z.s&&u<z.e);if(!g||g.r==null){nBad++;flagBad++;continue}
  const R=g.r===c.r,f=q=>/^(m|m7|dim|m7♭5)$/.test(q)?1:q==='sus4'?2:0,T=R&&f(g.q)===f(c.q);root+=R;tri+=T;ok+=R&&g.q===c.q;
  if(T){nOk++;flagOk+=g.c<.35}else{nBad++;flagBad+=g.c<.35}
  if(c.iv&&T){inv++;invOk+=g.b===(c.r+E.Q[c.q].iv[1])%12}}t+=c.d}}
 console.log(name,'root',(root/tot).toFixed(3),'majmin',(tri/tot).toFixed(3),'exact',(ok/tot).toFixed(3),'inv',(invOk/inv).toFixed(2),'flag|wrong',(flagBad/nBad).toFixed(2),'flag|right',(flagOk/nOk).toFixed(2))}})();
