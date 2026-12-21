// No file paths, Connector credentials, media or session state are stored here.
// Each range is served only by the requesting tab, including after a worker restart.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  const data=event.data?.json();
  if(!/^[\w-]{32}$/.test(data?.token))return;
  event.waitUntil((async()=>{
    // A browser may have switched accounts while the push was in flight.
    const access=await fetch('/api/access',{cache:'no-store',signal:AbortSignal.timeout(3500)})
      .then(r=>r.ok?r.json():null).catch(()=>null);
    const same=!!data.account&&access?.accountKey===data.account;
    const grouped=same&&data.status==='已完成'&&/^[\w-]{32}$/.test(data.group);
    await self.registration.showNotification(same?data.status:'Codex',{
      body:same?[data.title,data.computer].filter(Boolean).join(' · '):'请登录对应账号查看任务。',
      tag:grouped?data.group:data.token,data:{token:data.token}
    });
  })());
});
self.addEventListener('notificationclick', event=>{
  event.notification.close();
  const token=event.notification.data?.token;
  if(!/^[\w-]{32}$/.test(token))return;
  event.waitUntil((async()=>{
    const url=new URL('/#notice='+token,self.location.origin);
    const clients=await self.clients.matchAll({type:'window'});
    const existing=clients.find(c=>new URL(c.url).pathname==='/');
    if(existing){
      await existing.focus();
      existing.postMessage({type:'anywhere.notice',token});return;
    }
    await self.clients.openWindow(url.href);
  })());
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !/^\/_local-media\/[a-f0-9-]{36}$/.test(url.pathname)) return;
  event.respondWith(serve(event, url.pathname));
});

async function serve(event, key) {
  const client = event.clientId && (await self.clients.get(event.clientId));
  const request = event.request;
  if (!client || !['audio', 'video'].includes(request.destination)) return new Response(null, { status: 403 });
  const channel = new MessageChannel();
  const port = channel.port1;
  function read(offset) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        port.close();
        reject(Error('timeout'));
      }, 30000);
      port.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (data?.error) reject(Error('unavailable'));
        else resolve(data);
      };
      if (offset === undefined) client.postMessage({ type: 'anywhere.media', key }, [channel.port2]);
      else port.postMessage(offset);
    });
  }
  try {
    const { size, type } = await read();
    const range = request.headers.get('range');
    const match = range && /^bytes=(\d*)-(\d*)$/.exec(range);
    let start = match ? (match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))) : 0;
    const end = match && match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if ((range && !match) || start > end || !Number.isSafeInteger(start)) {
      port.close();
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
    }
    const headers = {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (match) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const bytes = await read(start);
          if (!(bytes instanceof Uint8Array) || !bytes.length) throw Error('empty');
          const slice = bytes.subarray(0, end - start + 1);
          controller.enqueue(slice);
          start += slice.length;
          if (start > end) {
            controller.close();
            port.close();
          }
        } catch (e) {
          port.close();
          controller.error(e);
        }
      },
      cancel() {
        port.close();
      },
    });
    return new Response(body, { status: match ? 206 : 200, headers });
  } catch {
    port.close();
    return new Response(null, { status: 410 });
  }
}
