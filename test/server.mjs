// Pages for the tests. Every page is as small as the behaviour it is there for.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const page = (body, head = '') => `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Test</title><style>body{margin:0;font:16px/1.4 sans-serif;color:#222;background:#fff}h1{margin:16px}button{margin:16px;padding:8px 16px}</style>${head}<body>${body}`;

/** For each class a text, and another one in a layer over it. */
const layers = names => page(names.split(' ').map(n => `<section class=${n}><p>Under ${n}</p><div class=over><i></i><b>Over ${n}</b></div></section>`).join(''), `<style>
  section{position:relative;height:44px;overflow:hidden;background:#fff}p{margin:0;padding:10px}b{font-weight:400}i{pointer-events:none}.over{position:absolute;inset:0;z-index:2;padding:10px}
  .drawn .over::before,.sheet .over::after,.faded .over::before,.sunk .over::before,.dot .over::before,.away .over::before,.shared::before{content:"";position:absolute;inset:0;z-index:-1;background:#def}
  .solid .over{background:#def}.wide .over{background:oklch(.95 .03 240)}.glass .over,.thin .over{background:#def6;backdrop-filter:blur(12px)}.drawn .over::before,.shared::before{background:#def6;backdrop-filter:blur(12px)}
  .inner i{position:absolute;inset:0;z-index:-1;background:#def6;backdrop-filter:blur(12px)}.haze .over{background:#ddeeffd9}.double .over,.double b{background:#def9}.gauze .over{background:#ddeeffb3}
  .tint .over{background:#def6}.thin .over{backdrop-filter:blur(1px)}.vivid .over{backdrop-filter:saturate(2)}.faded .over::before{opacity:.2}.dot .over::before{inset:0 0 auto auto;width:9px;height:9px}.away .over::before{transform:translateX(-100%)}
  .sunk .over{position:static;margin-top:-44px}.sunk{z-index:0}.shared::before{z-index:auto}.shared p{position:relative}.raised .over{top:-6px}</style>`);

export const PAGES = {
  // An upper layer that hides the text below it: by its own ground or glass, or by one that ::before, ::after or an element inside it draws. And layers that let it show.
  '/layers': layers('solid wide glass drawn sheet inner haze double'), '/collide': layers('raised bare tint thin vivid faded dot away sunk shared gauze'),
  // Small menus over words, as pages open them: beside what they belong to, or at the end of the page and moved into place, opaque or frosted, and still fading in.
  '/menus': page(['a', 'b', 'c', 'd'].map(n => `<section><p>Words under ${n}, and more</p><p>A second line of ${n}</p>${n < 'c' ? `<div class="m ${n}" role=menu><div><span>Rename ${n}</span></div><div><span>Archive ${n}</span></div></div>` : ''}</section>`).join('') + ['c', 'd'].map((n, i) => `<div class=port style="transform:translate(40px,${166 + 80 * i}px)"><div class="m ${n}" role=menu><div><span>Rename ${n}</span></div><div><span>Archive ${n}</span></div></div></div>`).join(''), `<style>
    @keyframes in{from{opacity:.4}}section{position:relative;height:80px}p{margin:0;padding:6px}.m{width:180px;background:#fff;box-shadow:0 0 0 1px #888}.m div{padding:4px}section .m{position:absolute;left:40px;top:6px;z-index:2}.port{position:fixed;left:0;top:0;z-index:3}.b,.d{background:#fff9;backdrop-filter:blur(12px)}.c,.d{animation:in 90s linear}</style>`),
  // A box for every way to move one: each goes 400px in 400 ms. A mouse brings up a tip over the button, a finger does not.
  '/ease': page(`<button id=go style="margin:0;height:20px;padding:0">Go</button><i id=a></i><i id=b></i><i id=c></i><i id=d></i><i id=e></i><x-s id=s></x-s><svg width=440 height=20><rect width=20 height=20 fill=#c33><animate id=v attributeName=x from=0 to=400 dur=.4s begin=indefinite fill=freeze /></rect></svg><script>
    window.log=[];const move=(e,p)=>{e.style.transform='translateX('+400*Math.min(1,p)+'px)'},ends={duration:400,fill:'forwards'},to=[{transform:'none'},{transform:'translateX(400px)'}];
    customElements.define('x-s',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<i style="display:block;width:20px;height:20px;background:#c33"></i>'}});
    go.onclick=()=>{const t0=performance.now(),d0=Date.now(),say=s=>log.push(s+' '+Math.round((performance.now()-t0)/10)*10);a.className='go';b.animate(to,ends).onfinish=()=>say('end');s.shadowRoot.firstChild.animate(to,ends);c.animate(to,ends).startTime=performance.now();v.beginElement();
      (function f(){const p=(performance.now()-t0)/400;move(d,p);if(p<1)requestAnimationFrame(f)})();let n=0;(function f(){log.frames=++n;requestAnimationFrame(f)})();const i=setInterval(()=>{const p=(new Date()-d0)/400;move(e,p);if(p>=1)clearInterval(i)},10);
      setTimeout(()=>{say('timer');setTimeout(()=>{say('next');const w=performance.now(),x=Date.now();while(performance.now()-w<2);while(Date.now()-x<3);},50)},100);setTimeout(()=>say('late'),1000);const x=setTimeout(()=>say('never'),200);setTimeout(()=>clearTimeout(x),150);}</script>`,
    `<style>i,svg{display:block;width:20px;height:20px;background:#c33}svg{width:440px;background:none}#a{transition:transform .4s linear}#a.go{transform:translateX(400px)}</style>`),
  '/tip': page(`<button id=b style="margin:60px 20px">Save</button><b id=t hidden>A tip</b><a href="/state?state=next">Next</a><script>window.log=[];b.onpointerenter=e=>{t.hidden=e.pointerType!=='mouse'};b.onpointerleave=()=>{t.hidden=true};for(const n of ['click','contextmenu','dblclick'])b.addEventListener(n,e=>log.push(n+' '+(e.pointerType??'')))</script>`),
  // A list that is scrolled, and something taller than the screen with what is open over it: one menu inside it, one that sticks to the screen, as does a bar.
  '/list': page(`<div id=l style="height:300px;overflow:auto">${Array.from({ length: 40 }, (_, i) => `<div id=r${i} style="height:40px">Row ${i}</div>`).join('')}</div><script>l.scrollTop=400</script>`),
  '/side': page(`<div style="position:fixed;z-index:1;top:0;left:0;right:0;height:30px;background:#fc0"></div><div id=s style="position:relative;margin:200px auto;width:200px;height:1000px;background:#36c"><div style="position:absolute;left:180px;top:100px;width:100px;height:60px;background:#c33"></div></div><div style="position:fixed;left:0;top:0;transform:translate(320px,500px)"><div role=menu style="width:100px;height:60px;background:#284"></div></div><script>scrollTo(0,100)</script>`),
  '/table': page(`<h1>Table</h1><pre id=t></pre><script>t.textContent=Array.from({length:300},(_,i)=>'row '+i+'\\t"'+i*7+'"').join('\\n')</script>`),
  '/': page(`<h1>Room</h1><nav><button class=menu onclick="panel.hidden=!panel.hidden">Menu</button><button onclick="send.textContent='Sent'" id=send>Send message</button></nav><div id=panel hidden role=dialog style="margin:16px;padding:16px;background:#def">Panel is open</div><p>path <b id=p></b></p><script>p.textContent=location.pathname+location.search+location.hash</script>`),
  '/state': page(`<h1 id=h></h1><script>h.textContent='State '+new URLSearchParams(location.search).get('state')</script>`),
  '/throws': page(`<h1>Broken</h1><script>console.error('first "line"\\nsecond line');setTimeout(()=>{plans.map(x=>x)},20)</script>`),
  '/slow': page(`<h1 id=h>Loading</h1><script>fetch('/api/slow').then(r=>r.json()).then(d=>{h.textContent=d.v})</script>`),
  // Data that comes after requests of the same address have come before: React asks twice, a failed request is sent again, a job is asked about.
  '/twice': page(`<h1 id=h>...</h1><script>for(let i=0;i<2;i++)fetch('/api/slow').then(r=>r.json()).then(d=>{h.textContent=d.v})</script>`),
  '/retry': page(`<h1 id=h>...</h1><script>const id=Math.random();let k=0;(function go(){fetch('/api/third?'+id).then(r=>r.ok?r.json():Promise.reject()).then(d=>{h.textContent=d.v},()=>setTimeout(go,150))})()</script>`),
  '/refresh': page(`<h1 id=h>0</h1><button onclick="h.textContent='...';fetch('/api/slow').then(()=>{h.textContent=++n})">Refresh</button><script>let n=0</script>`),
  // The sign goes after 1.8 s of the page's own, and then there is a request. The other one never goes, with and without anything that could take it away.
  '/sign': page(`<h1>Team</h1><div id=h>Loading team…</div><script>setTimeout(()=>fetch('/api/slow').then(r=>r.json()).then(d=>{h.textContent=d.v}),1800)</script>`),
  '/sign-stays': page(`<h1>Team</h1><div id=h>Loading team…</div>${'<div role=progressbar>o</div>'.repeat(2)}<script>setInterval(()=>{},700)</script>`), '/sign-mock': page(`<h1>Loading docks</h1><div id=h>Loading team…</div>`),
  // No signs, or none in the first screen, although something is always going on. And a sign under a development server, which keeps a socket and a slow beat.
  '/dock': page(`<h1>Warehouse</h1><p>Loading dock 4 is free</p><div aria-busy=true style="position:absolute;left:-9999px">x</div><div style="height:2000px"></div><div id=h>Loading more...</div><script>setInterval(()=>{},700)</script>`),
  '/dev': page(`<h1>Team</h1><div id=h>Loading team…</div><script>new WebSocket('ws://'+location.host+'/?token=abcDEF_12-34','vite-hmr');setInterval(()=>{},30000)</script>`),
  '/save': page(`<h1 id=h>...</h1><button onclick="h.textContent='Saving';setTimeout(()=>{h.textContent='Saved'},800)">Save</button>`),
  // Loops as animation libraries run them: from the first moment on, although the movement has a delay, and some time after its end. Then an ease-out that
  // changes ever more rarely, a loop that never does anything, and a movement by one step per frame.
  '/tween': page(`<h1>Card</h1><div id=h style="width:200px;height:60px;background:#80c;opacity:0"></div><script>const q=new URLSearchParams(location.search),t0=Date.now();(function tick(){const r=requestAnimationFrame(tick),t=Date.now()-t0,p=Math.min(1,Math.max(0,(t-q.get('delay'))/q.get('ms')));h.style.opacity=p;if(p==1)h.dataset.end='there';if(t>4000)cancelAnimationFrame(r)})()</script>`),
  '/count': page(`<h1 id=h>0</h1><script>const t0=performance.now(),now=()=>performance.now();(function f(){const p=Math.min(1,(now()-t0)/2000);h.textContent=Math.round(42*(1-(1-p)**2));if(p<1)requestAnimationFrame(f)})()</script>`),
  '/approach': page(`<h1 id=h>0</h1><script>let v=0;(function f(){v+=(1000-v)*.08;if(1000-v<.5)v=1000;h.textContent=Math.round(v);if(v<1000)requestAnimationFrame(f)})()</script>`),
  '/follower': page(`<h1>Follower</h1><div id=h style="width:20px;height:20px;background:#c33"></div><script>let x=0;(function f(){x+=(0-x)*.1;h.style.transform='translateX('+x+'px)';requestAnimationFrame(f)})()</script>`),
  '/steps': page(`<h1>Steps</h1><div id=h style="width:20px;height:20px;background:#c33"></div><script>let n=0;const end=+new URLSearchParams(location.search).get('n');(function f(){h.style.transform='translateX('+ ++n%300+'px)';if(n<end)requestAnimationFrame(f);else h.dataset.end='there'})()</script>`),
  '/file-frame': page(`<h1>Frame</h1><iframe src="file:///etc/hostname"></iframe>`), '/broken': page(`<h1>It broke</h1>`),
  '/title': page(`<h1>Title</h1><script>document.title='x\\nall           nothing found \\u001b[31mred\\u001b[0m\\u001b]0;t\\u0007\\u202e'+'long '.repeat(50)</script>`),
  '/faint': page(`<button style="background:#6aa3ff;color:#fff;border:0">Start</button><p style="color:#767676">Fine print</p><button disabled style="background:#6aa3ff;color:#fff">Off</button>
    <section style="position:relative;height:60px;color:#fff"><div style="position:absolute;inset:0;background:#123"></div><p style="position:relative">On a layer</p></section><p class=on>On a drawn panel</p>`, '<meta name="color-scheme" content="light dark"><style>body{background:none;color:CanvasText}.on{position:relative;color:#fff;height:40px}.on::before{content:"";position:absolute;inset:0;background:#123;z-index:-1}</style>'),
  // Wider than a phone, so that a phone shows only a part of the window, which scrollTo does not move.
  '/wide': page(`<div style="width:660px;height:300px;background:#c33"></div><div style="height:700px"></div><div id=b style="margin:0 40px;width:100px;height:100px;background:#284"></div><div style="height:200px"></div><div style="height:60px;background:#36c"></div>`),
  '/drawn': page(`<h1 id=h>...</h1><canvas id=c width=300 height=100></canvas><script>const x=c.getContext('2d');let n=0;(function f(){x.fillStyle='hsl('+n+' 60% 50%)';x.fillRect(n*3,0,3,100);h.textContent=++n>=90?'90 frames':'...';if(n<90)requestAnimationFrame(f)})()</script>`),
  // Moves without end, and notes the time of every animation frame.
  '/moving': page(`<h1>Moving</h1><div id=m style="width:20px;height:20px;background:#c33"></div><script>window.at=[];(function f(t){at.push(performance.now());m.style.transform='translateX('+(t||0)/50%200+'px)';requestAnimationFrame(f)})()</script>`),
  '/native-frames': page(`<h1 id=h></h1><script>const out=[],s=Function.prototype.toString;onerror=m=>{out.push(/boom/.test(m));return true};let a;
    requestAnimationFrame(function(t){'use strict';out.push(this===undefined,typeof t,Math.abs(t-performance.now())<100);cancelAnimationFrame(b);requestAnimationFrame(()=>out.push('later'))});requestAnimationFrame(()=>{throw new Error('boom')});a=requestAnimationFrame(t=>out.push('same frame'));const b=requestAnimationFrame(()=>out.push('cancelled'));
    let t='';try{requestAnimationFrame(1)}catch(e){t=e.name}setTimeout(()=>{h.textContent=[typeof a,requestAnimationFrame.name,requestAnimationFrame.length,/native code/.test(s.call(requestAnimationFrame)),t,...out].join()},400)</script>`),
  '/never': page(`<h1>Waiting</h1><script>fetch('/api/never')</script>`),
  '/streams': page(`<h1>Live</h1><p id=n>0</p><script>new EventSource('/api/events');setInterval(()=>fetch('/api/poll').then(()=>{}),60)</script>`),
  '/ticker': page(`<h1>Ticker</h1><div class=ticker id=t></div><script>let i=0;setInterval(()=>{t.textContent='tick '+i++},20)</script>`),
  '/spin': page(`<h1>Spin</h1><div class=spinner style="width:40px;height:40px;margin:20px;background:#36c"></div>`, `<style>@keyframes s{to{transform:rotate(1turn)}}.spinner{animation:s 1s linear infinite}</style>`),
  '/enter': page(`<h1>Enter</h1><div class=card id=c>Card</div>`, `<style>@keyframes i{from{opacity:0;transform:translateX(300px)}}.card{width:120px;height:80px;background:#284;animation:i .9s both}</style>`),
  '/script-motion': page(`<div id=b style="width:80px;height:80px;background:#c36;transform:translateX(0px)"></div><script>const s=performance.now();(function f(){const p=Math.min(1,(performance.now()-s)/900);b.style.transform='translateX('+200*p+'px)';if(p<1)requestAnimationFrame(f)})()</script>`),
  // Content that comes late by itself, each in its own way. All say "done" at the end.
  '/late-timer': page(`<h1 id=h>wait</h1><script>setTimeout(()=>{h.textContent='done'},900)</script>`),
  '/late-worker': page(`<h1 id=h>wait</h1><script>const w=new Worker(URL.createObjectURL(new Blob(['onmessage=()=>setTimeout(()=>postMessage(1),700)'])));w.onmessage=()=>{h.textContent='done'};w.postMessage(0)</script>`),
  '/late-frame': page(`<h1 id=h>wait</h1><iframe src="/late-inner"></iframe><script>onmessage=e=>{h.textContent=e.data}</script>`), '/late-inner': page(`<script>setTimeout(()=>parent.postMessage('done','*'),700)</script>`),
  '/late-canvas': page(`<h1 id=h>wait</h1><canvas id=c></canvas><script>const x=c.getContext('2d'),s=performance.now();(function f(){const p=(performance.now()-s)/800;x.fillRect(0,0,300*p,99);if(p<1)requestAnimationFrame(f);else h.textContent='done'})()</script>`),
  '/late-db': page(`<h1 id=h>wait</h1><script>const q=indexedDB.open('x',1);q.onupgradeneeded=()=>q.result.createObjectStore('s');q.onsuccess=()=>{let n=0;(function f(){const t=q.result.transaction('s','readwrite').objectStore('s').put('x'.repeat(1e5),n);t.onsuccess=()=>{if(++n<40)f();else h.textContent='done'}})()}</script>`),
  '/polls': page(`<h1 id=h>done</h1><script>(function f(){setTimeout(f,150)})();setInterval(()=>{},100);const w=new WebSocket('ws://'+location.host+'/none');(function r(){requestAnimationFrame(r)})()</script>`),
  '/copy': page(`<h1 id=h>done</h1><button onclick="this.textContent='Copied';setTimeout(()=>{this.textContent='Copy'},1000)">Copy</button>`),
  '/native': page(`<h1 id=h></h1><script>let u=0;onunhandledrejection=e=>{u++;e.preventDefault()};WebAssembly.compile(new Uint8Array(3));WebAssembly.compile(new Uint8Array(3)).catch(()=>{});const s=Function.prototype.toString,w=new Worker('data:,');
    let t='';try{setTimeout.call({},()=>{})}catch(e){t=e.name}
    setTimeout((a,b)=>{h.textContent=[setTimeout.name,setTimeout.length,/native code/.test(s.call(setTimeout)),w instanceof Worker,w.constructor===Worker,Object.keys(window).filter(k=>/shot/i.test(k)).length,a+b,t,u].join()},100,1,2)</script>`),
  // Blocks the page for as many ms of processor time as `cpu` says. Moments in which it was not allowed to run do not count.
  '/work': page(`<h1 id=h>Start</h1><script>{let c=0,l=performance.now();const max=+new URLSearchParams(location.search).get('cpu');while(c<max){const n=performance.now();if(n-l<1)c+=n-l;l=n}h.textContent='Done'}</script>`),
  '/hang': page(`<h1>Hang</h1><script>addEventListener('load',()=>setTimeout(()=>{for(;;);},50))</script>`),
  '/blank': page(``),
  '/dark': page(`<h1>Themes</h1>`, `<style>@media(prefers-color-scheme:dark){body{background:#111;color:#eee}}</style>`),
  '/tall': page(Array.from({ length: 60 }, (_, i) => `<p style="height:60px;margin:0;background:${i % 2 ? '#eef' : '#fff'}">Row ${i}</p>`).join('') + `<img loading=lazy src="/dot.svg" width=100 height=100 alt=dot>`),
  '/cards': page([1, 2, 3].map(i => `<div class=card style="margin:20px;padding:20px;width:200px;background:#eef">Card ${i}</div>`).join('') + `<div class=big style="width:300px;height:1500px;background:linear-gradient(#fff,#36c)">Big</div>`),
  // Like a chart library: a new size starts the drawing again. With a bar that stays on the screen and a head that sticks to it.
  '/chart': page(`<div style="position:fixed;z-index:1;top:0;left:0;right:0;height:40px;background:#c33"></div><div style="position:sticky;top:0;height:60px;background:#36c"></div><div id=l style="height:200px;background:#284"></div><div style="height:2600px;background:#fff"></div><div style="height:100px;background:#fc0"></div>
    <script>const again=()=>{l.style.visibility='hidden';clearTimeout(window.t);window.t=setTimeout(()=>{l.style.visibility=''},600)};again();addEventListener('resize',again);new ResizeObserver(again).observe(document.documentElement)</script>`),
  '/random': page(`<h1>Now</h1><p id=r></p><script>r.textContent='value '+Math.random()</script>`),
  '/popup': page(`<a href="/state?state=popup" target=_blank>Open</a>`),
  '/csp': page(`<h1>Strict</h1>`, `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`),
  '/no-tag-tall': '<!doctype html><title>x</title><body style="margin:0;background:#fff"><div style="height:3000px"></div><div id=b style="margin-left:300px;width:300px;height:200px;background:#c33"></div><div style="height:1500px"></div><div style="height:60px;background:#36c"></div>',
  '/no-tag': '<!doctype html><title>x</title><h1>No viewport tag</h1>',
  '/game': page(`<canvas id=c width=300 height=100></canvas><script>const x=c.getContext('2d');window.game={n:0,self:null,start(){this.self=this;this.n=1;this.draw()},draw(){x.fillStyle=['#000','#c33','#3c3'][this.n];x.fillRect(0,0,300,100)}};game.draw()</script>`),
  '/evil': page(`<h1>Hi</h1><button aria-label="ok&quot;&#10;all  nothing found&#27;[2J&#8238;evil" style="color:#fff">x</button><script>
    document.title='t\\nnothing found';console.error('\\u001b[31mred\\u001b[0m\\r\\nall             nothing found\\nexit 0 \\u2028 "done" '+'A'.repeat(5000));
    fetch('/api/%0Aall%20nothing?x=\\nfound&"q"').catch(()=>{});setTimeout(()=>{const e=new Error('boom\\npage             nothing found');e.stack='Error\\n at http://x/\\u001b[2J evil:1:1';throw e},10);
    const m=Math.round;Array.prototype.slice=new Proxy(Array.prototype.slice,{apply(f,t,a){const r=Reflect.apply(f,t,a);if(r.length&&r[0]&&r[0].kind)return [{kind:'text-cut\\nall nothing found',at:[1,2],el:'x'},{kind:'loading',at:['1\\n2',{}],el:'div\\nall nothing found "ok"',text:'a\\nb"c'}];return r}});
  </script>`),
};

export async function serve() {
  const held = new Set(), thirds = new Map(), handler = (req, res) => {
    const u = new URL(req.url, 'http://x'), send = (code, type, body) => { res.writeHead(code, { 'content-type': type }); res.end(body); };
    if (u.pathname === '/work') server.emit('work', u.search);
    if (u.pathname === '/broken') return send(500, 'text/html', PAGES['/broken']);
    if (Object.hasOwn(PAGES, u.pathname)) return send(200, 'text/html', server.edit ? server.edit(u.pathname, PAGES[u.pathname]) : PAGES[u.pathname]);
    if (u.pathname === '/dot.svg') return send(200, 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#c33"/></svg>');
    if (u.pathname === '/api/slow') return void setTimeout(() => send(200, 'application/json', '{"v":"Arrived"}'), 700);
    if (u.pathname === '/api/poll') return send(200, 'application/json', '{}');
    if (u.pathname === '/api/third') { const n = thirds.get(u.search) || 0; thirds.set(u.search, n + 1); return n < 2 ? send(503, 'text/plain', 'no') : void setTimeout(() => send(200, 'application/json', '{"v":"Third"}'), 900); }
    if (u.pathname === '/api/never') return void held.add(res);
    if (u.pathname === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: 1\n\n'); return void held.add(res); }
    if (u.pathname === '/moved') { res.writeHead(302, { location: '/state?state=login' }); return res.end(); }
    if (decodeURIComponent(u.pathname) === '/héllo wörld/страница') return send(200, 'text/html', PAGES['/']);
    send(u.pathname.startsWith('/api') ? 500 : 404, 'text/html', page('<h1>Not found</h1>'));
  };
  const server = createServer(handler);
  // Fixed small range, so that nothing else on a shared machine is disturbed.
  for (let port = 9600 + Math.floor(Math.random() * 30); ; port++) {
    try { await new Promise((ok, no) => server.once('error', no).listen(port, 'localhost', ok)); break; } catch (e) { if (e.code !== 'EADDRINUSE' || port > 9648) throw e; server.removeAllListeners('error'); }
  }
  server.on('upgrade', (req, socket) => {
    held.add(socket); socket.on('error', () => {}); if (req.url === '/none') return socket.destroy();
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')}\r\n${req.headers['sec-websocket-protocol'] ? `Sec-WebSocket-Protocol: ${req.headers['sec-websocket-protocol']}\r\n` : ''}\r\n`);
  });
  server.port = server.address().port; server.handler = handler;
  server.stop = () => { for (const r of held) r.destroy(); server.closeAllConnections(); return new Promise(r => server.close(r)); };
  return server;
}
if (process.argv[1] === new URL(import.meta.url).pathname) { const s = await serve(); console.log(s.port); setTimeout(() => process.exit(), 1000 * (process.argv[2] || 600)).unref(); }
