const UPSTREAM = 'https://script.google.com/macros/s/AKfycbxUDNY65ZQ6FRANNPLPBXO0uvnbAVE7wE4YWdeQf3jnfcs579sDarDZYCQWPi9u9KWsVQ/exec';
const ACTIONS = new Set(['assign', 'cancelDeadline', 'chatList', 'chatPost', 'chatRead', 'getDetails', 'getFeedback', 'getInbox', 'getList', 'getRegistration', 'markRead', 'query', 'register', 'remind', 'replyMessage', 'reset', 'reveal', 'sendMessage', 'setDeadline', 'submitFeedback', 'updateRegister']);
const MAX_PAYLOAD = 32 * 1024;
const OVER_LIMIT = new Error('over-limit');
const reply = (status, payload) => new Response(JSON.stringify(payload), {
  status,
  headers: {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}
});
const error = (status,message) => reply(status,{success:false,message});
async function boundedText(req) {
  if (Number(req.headers.get('Content-Length') || 0) > MAX_PAYLOAD) throw OVER_LIMIT;
  if (!req.body) return '';
  const reader=req.body.getReader(), chunks=new TextDecoder('utf-8',{fatal:true});
  let output='', bytes=0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      if (done) return output+chunks.decode();
      bytes+=value.length;
      if(bytes>MAX_PAYLOAD){await reader.cancel();throw OVER_LIMIT;}
      output+=chunks.decode(value,{stream:true});
    }
  } finally {reader.releaseLock();}
}
async function relay(body, send) {
  const signal=AbortSignal.timeout(15000);
  const original=await send(UPSTREAM,{
    method:'POST', headers:{'Content-Type':'text/plain;charset=UTF-8','Accept':'application/json'},
    body, redirect:'manual', signal
  });
  if (![302,303].includes(original.status)) return original;
  // Apps Script executes the POST once, then returns its text via a Google content redirect.
  // Never resend the submitted form to the redirect destination.
  const next=new URL(original.headers.get('Location')||'',UPSTREAM);
  if(next.protocol!=='https:'||next.hostname!=='script.googleusercontent.com'||
     next.port||next.username||next.password||next.pathname!=='/macros/echo') throw Error('unexpected redirect');
  return send(next.href,{method:'GET',headers:{'Accept':'application/json'},redirect:'manual',signal});
}
export async function onRequest({request},send=fetch){
  if(request.method!=='POST')return error(405,'请使用 POST 请求。');
  const origin=request.headers.get('Origin');
  if(origin&&origin!==new URL(request.url).origin)return error(403,'请从盲盒页面提交。');
  if(!/^(?:text\/plain|application\/json)(?:\s*;|$)/i.test(request.headers.get('Content-Type')||''))return error(415,'请求格式不支持。');
  let raw, data;
  try { raw=await boundedText(request);data=JSON.parse(raw); }
  catch(e){return e===OVER_LIMIT?error(413,'内容太长。'):error(400,'请求格式不对。');}
  if(!data||!ACTIONS.has(data.action))return error(400,'未知操作。');
  try{
    const upstream=await relay(raw,send);
    if(!upstream.ok)return error(502,'报名服务暂时不可用，请稍后再试。');
    const payload=await upstream.json();
    if(!payload||typeof payload.success!=='boolean')return error(502,'报名服务返回异常。');
    return reply(200,payload);
  }catch(_){return error(502,'报名服务暂时连不上，请稍后再试。');}
}
