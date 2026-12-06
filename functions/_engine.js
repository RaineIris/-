const apiResponse=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const bad=(message,extra={})=>({success:false,message,...extra}), good=(x={})=>({success:true,...x});
const text=(v,max=200)=>typeof v==='string'?v.trim().slice(0,max):'';
const uid=()=>crypto.randomUUID(), enc=new TextEncoder();
const equal=(a,b)=>{let d=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)d|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);return d===0};
async function digest(key,v){const k=await crypto.subtle.importKey('raw',enc.encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);return [...new Uint8Array(await crypto.subtle.sign('HMAC',k,enc.encode(v)))].map(x=>x.toString(16).padStart(2,'0')).join('')}
const RECEIPT_SITE='https://gift-exchange-box.pages.dev';
const RECEIPT_AGE=48*60*60*1000;
const RECEIPT_TOKEN=/^[a-f0-9-]{36}\.[0-9]{13}\.[a-f0-9]{64}$/i;
async function receiptLink(key,id,at){
 const payload=id+'.'+(at+RECEIPT_AGE);
 return RECEIPT_SITE+'/received#'+payload+'.'+await digest(key,'gift-receipt|'+payload);
}
const KEYS=['nickname','email','address','time','categories','remarks','diet','wishlist'];
const names={nickname:'昵称',email:'邮箱',address:'地址',time:'时间',categories:'品类',remarks:'备注',diet:'忌口',wishlist:'许愿',receivedTime:'收货时间',receivedContent:'收货内容',guess:'猜测',revealResult:'揭晓结果'};
function entry(d){let v={nickname:text(d.nickname,36),email:text(d.email,254),address:text(d.address,500),time:text(d.time,80)||'我都行！',categories:text(d.categories,160)||'无所谓',remarks:text(d.remarks,500)||'无',diet:text(d.diet,500)||'无',wishlist:text(d.wishlist,500)||'无'};if(!v.nickname||!v.address||!/^\S+@[^\s@]+\.[^\s@]+$/.test(v.email)||/[<>\u0000-\u001f]/.test(v.nickname))return null;return v;}
const phases={preparing:'准备点单',ordered:'已下单',onway:'骑手已取货，外卖在路上',received:'已收到外卖'};
const shortTime=t=>new Date(t+28800000).toISOString().slice(5,16).replace('T',' ');
function choosePairs(users,mutual){
 if(users.length<2||users.length>60)return null;
 const random=(xs)=>[...xs].sort((a,b)=>a.key-b.key).map(x=>x.id);
 const adj=new Map(users.map(a=>[a.id,users.filter(b=>b.id!==a.id&&b.address.trim()!==a.address.trim()).map(b=>b.id)]));
 if([...adj.values()].some(xs=>xs.length===0))return null;
 const seen=new Map(),used=new Set();let budget=75000;
 function next(){
  if(--budget<0)return false;
  if(seen.size===users.length)return true;
  let best,choices;
  for(const {id} of users)if(!seen.has(id)){
   const v=adj.get(id).filter(t=>!used.has(t)&&(mutual||seen.get(t)!==id));if(!v.length)return false;
   if(!choices||v.length<choices.length){best=id;choices=v}
  }
  for(const id of random(choices.map(id=>({id,key:Math.random()})))){
   seen.set(best,id);used.add(id);
   if(next())return true;
   used.delete(id);seen.delete(best);
  }
  return false;
 }
 return next()?seen:null;
}
async function app(d,env,ip='test',alarmDeadline){
 const db=env.BOX, key=env.BOX_KEY, a=d.action, now=Date.now();if(!db||!key)return bad('服务未配置。');
 const q=(s,...v)=>db.prepare(s).bind(...v), all=async(s,...v)=>(await q(s,...v).all()).results??[], one=(s,...v)=>q(s,...v).first(), run=(s,...v)=>q(s,...v).run(), count=r=>r.meta?.changes??0;
 const state=()=>one('SELECT * FROM round_state WHERE id=1'), pBy=id=>one('SELECT * FROM people WHERE id=?',id);
 const lookup=n=>one('SELECT * FROM people WHERE nickname=?',n);
 const cfg=await state();if(!cfg)return bad('活动尚未初始化。');
 const closed=r=>!!(r.assigned||(r.deadline&&r.deadline<=now));
 const status=r=>({assigned:!!r.assigned,closed:closed(r),revealed:!!r.revealed,deadline:r.deadline?new Date(r.deadline).toISOString():''});
 const authorized=async(adm=false)=>{
  const bucket=await digest(key,(adm?'admin|':'guest|')+ip+'|'+(adm?'':text(d.originalNickname||d.nickname,36).toLowerCase()));
  const attempts=await one('SELECT attempts,until FROM auth_attempt WHERE bucket=?',bucket);
  if(attempts&&attempts.until>now&&attempts.attempts>=8)return null;
  let match=null;
  if(adm){ if(env.BOX_ADMIN&&typeof d.password==='string'&&equal(d.password,env.BOX_ADMIN))match=true; }
  else {
   const row=await lookup(text(d.originalNickname||d.nickname,36));
   if(row&&/^\d{4}$/.test(d.password)&&equal(row.pwd,await digest(key,row.id+':'+d.password)))match=row;
  }
  if(match){if(attempts)await run('DELETE FROM auth_attempt WHERE bucket=?',bucket);return match}
  await run(`INSERT INTO auth_attempt VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN until<=? THEN 1 ELSE attempts+1 END,until=CASE WHEN until<=? THEN excluded.until ELSE until END`,bucket,now+120000,now,now);
  return null;
 };
 const mail=(r,e,k,side,recipientId,id)=>q('INSERT INTO mail_outbox(id,epoch,to_email,kind,side,recipient_id,message_id) SELECT ?,?,?,?,?,?,? WHERE changes()=1 AND EXISTS (SELECT 1 FROM round_state WHERE epoch=?)',uid(),r.epoch,e,k,side,recipientId,['text','onway'].includes(k)?id:'',r.epoch);
 const assign=async(mutual,fromTimer=false)=>{
  const roster=await all('SELECT id,address,email FROM people ORDER BY id');
  const pairs=choosePairs(roster,mutual);
  if(!pairs)return bad('人数不足或有同地址，分配不了。');
  const token=uid();
  const deadlineGuard=fromTimer?' AND deadline=? AND allow_mutual=?':'';
  const writes=[q('UPDATE round_state SET assigned=1,deadline=NULL,pair_token=? WHERE id=1 AND epoch=? AND assigned=0 AND (SELECT COUNT(*) FROM people)=?'+deadlineGuard,token,cfg.epoch,roster.length,...(fromTimer?[cfg.deadline,Number(mutual)]:[]))];
  for(const p of roster){
   writes.push(q('UPDATE people SET target=? WHERE id=? AND EXISTS (SELECT 1 FROM round_state WHERE pair_token=?)',pairs.get(p.id),p.id,token));
   writes.push(q("INSERT INTO mail_outbox(id,epoch,to_email,kind,side,recipient_id) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM round_state WHERE pair_token=?)",uid(),cfg.epoch,p.email,'assigned','sending',p.id,token));
  }
  const result=await db.batch(writes);
  return count(result[0])?good({message:'已分配。'}):bad(fromTimer?'暂未分配。':'名单已变化，请刷新后再试。');
 };
 if(alarmDeadline!==undefined){
  if(!cfg.deadline||cfg.assigned||cfg.deadline!==alarmDeadline)return good({ignored:true});
  if(cfg.deadline>now)return good({pending:true,reason:'not_due'});
  const result=await assign(!!cfg.allow_mutual,true);
  if(result.success)return good({assigned:true});
  const latest=await state();
  if(!latest?.deadline||latest.assigned||latest.deadline!==alarmDeadline||latest.epoch!==cfg.epoch)return good({ignored:true});
  return good({pending:true,reason:'not_assigned'});
 }
 let live=cfg;
 if(!cfg.assigned&&cfg.deadline&&cfg.deadline<=now&&!['reset','assign','setDeadline','cancelDeadline','adminVerify'].includes(a)){
  await assign(!!cfg.allow_mutual,true);live=await state();
 }
 if(a==='getList'){const rows=await all('SELECT nickname FROM people ORDER BY rowid');return good({count:rows.length,list:rows.map(x=>x.nickname),...status(live)});}
 if(a==='getFeedback'){
  const rows=await all(`SELECT p.nickname,p.received_time,p.received_content,p.guess,g.nickname AS giver FROM people p LEFT JOIN people g ON g.target=p.id ORDER BY p.rowid`);
  return good({...status(live),feedbacks:rows.map(r=>({nickname:r.nickname,receivedTime:r.received_time,receivedContent:r.received_content,guess:r.guess,revealResult:live.revealed&&r.giver?(r.guess===r.giver?'✓':r.giver):''}))});
 }
 const adminActions=['adminVerify','setDeadline','cancelDeadline','assign','getDetails','reveal','reset'];
 if(adminActions.includes(a)){
  if(!await authorized(true))return bad('管理员口令不对或尝试过多。');
  if(a==='adminVerify')return good(status(live));
  if(a==='assign')return live.assigned?bad('已经分配过了。'):assign(!!d.allowMutual);
  if(a==='reveal'){
   const r=await run('UPDATE round_state SET revealed=1 WHERE id=1 AND assigned=1 AND epoch=?',live.epoch);return count(r)?good({message:'已揭晓。'}):bad('请先完成分配。');
  }
  if(a==='reset'){
   await db.batch([q('DELETE FROM mail_outbox'),q('DELETE FROM auth_attempt'),q('DELETE FROM messages'),q('DELETE FROM people'),q('UPDATE round_state SET epoch=epoch+1,assigned=0,revealed=0,deadline=NULL,allow_mutual=0,pair_token=NULL WHERE id=1')]);
   return good({message:'已开启新一轮。'});
  }
  if(a==='setDeadline'||a==='cancelDeadline'){
   if(live.assigned)return bad('本轮已分配。');
   const date=a==='setDeadline'?Date.parse(d.deadline):null;
   if(a==='setDeadline'&&(!Number.isFinite(date)||date<=now))return bad('截止时间必须晚于现在。');
   await run('UPDATE round_state SET deadline=?,allow_mutual=? WHERE id=1 AND assigned=0 AND epoch=?',date,Number(!!d.allowMutual),live.epoch);
   return good({message:date?'已设置截止。':'已取消截止。',deadline:date?new Date(date).toISOString():''});
  }
  const fields=Array.isArray(d.fields)?[...new Set(d.fields.filter(f=>Object.hasOwn(names,f)))]:[];
  const nicks=Array.isArray(d.nicknames)?d.nicknames.slice(0,60):[];
  const rows=(await all('SELECT p.*,g.nickname AS giver FROM people p LEFT JOIN people g ON g.target=p.id')).filter(p=>!nicks.length||nicks.includes(p.nickname));
  return good({fields,labels:names,rows:rows.map(r=>Object.fromEntries(['nickname',...fields].map(f=>[f,f==='receivedTime'?r.received_time:f==='receivedContent'?r.received_content:f==='revealResult'?(live.revealed?r.giver:''):r[f]])))});
 }
 if(a==='register'){
  const v=entry(d);if(!v||!/^\d{4}$/.test(d.password))return bad('请填写昵称、4 位密码、邮箱和地址。');
  if(closed(live))return bad('本轮报名已截止。');
  const id=uid(), pwd=await digest(key,id+':'+d.password);
  const written=await run(`INSERT OR IGNORE INTO people(id,pwd,${KEYS.join(',')}) SELECT ?,?,${KEYS.map(()=>'?').join(',')} FROM round_state WHERE id=1 AND epoch=? AND assigned=0 AND (deadline IS NULL OR deadline>?)`,id,pwd,...KEYS.map(k=>v[k]),live.epoch,Date.now());
  if(count(written))return good({message:'报名成功。'});
  return (await lookup(v.nickname))?bad('该昵称已报名。',{duplicate:true}):bad('报名状态已变化，请刷新。');
 }
 if(a==='confirmReceipt'){
  const error='这条确认链接已过期或不再适用，可以回网站用原来的「收到了」按钮。';
  const token=text(d.token,130);
  if(!RECEIPT_TOKEN.test(token)||!live.assigned)return bad(error);
  const [messageId,until,signature]=token.split('.');
  if(!equal(await digest(key,'gift-receipt|'+messageId+'.'+until),signature.toLowerCase())||Number(until)<now)return bad(error);
  const notice=await one(`SELECT m.giver,m.recipient,g.email
   FROM messages m JOIN people g ON g.id=m.giver JOIN people r ON r.id=m.recipient
   WHERE m.id=? AND m.kind='onway' AND m.from_id=m.giver AND m.to_id=m.recipient AND g.target=r.id`,messageId);
  if(!notice)return bad(error);
  const {giver,recipient,email}=notice;
  const nonce='receipt-'+await digest(key,giver+'|'+recipient), id=uid();
  const [written]=await db.batch([q(`INSERT OR IGNORE INTO messages(id,giver,recipient,from_id,to_id,kind,body,at,nonce)
   SELECT ?,?,?,?,?,'received',?,?,? WHERE EXISTS (SELECT 1 FROM round_state WHERE epoch=? AND assigned=1)
   AND EXISTS (SELECT 1 FROM messages WHERE id=? AND kind='onway')
   AND NOT EXISTS (SELECT 1 FROM messages WHERE giver=? AND recipient=? AND kind='received')`,
   id,giver,recipient,recipient,giver,phases.received,now,nonce,live.epoch,messageId,giver,recipient),
  mail(live,email,'received','sending',giver,id)]);
  if(count(written))return good({message:'收到啦，已匿名告诉对方。'});
  if(await one("SELECT id FROM messages WHERE giver=? AND recipient=? AND kind='received'",giver,recipient))return good({already:true,message:'已经告诉对方收到啦。'});
  return bad(error);
 }
 const userActions=['getRegistration','updateRegister','query','submitFeedback','chatList','chatPost','chatRead','getInbox','sendMessage','replyMessage','remind','markRead'];
 if(!userActions.includes(a))return bad('未知操作。');
 const fail=m=>bad(m,a.startsWith('chat')?{chatVersion:1}:{});
 const me=await authorized();if(!me)return fail('昵称或密码不对，或尝试太多。');
 if(a==='getRegistration')return closed(live)?bad('本轮报名已截止。'):good({...Object.fromEntries(KEYS.map(k=>[k,me[k]])),password:d.password});
 if(a==='updateRegister'){
  if(closed(live))return bad('本轮报名已截止。');
  const v=entry(d);if(!v)return bad('请核对报名信息。');
  const r=await run(`UPDATE OR IGNORE people SET ${KEYS.map(k=>k+'=?').join(',')} WHERE id=? AND EXISTS(SELECT 1 FROM round_state WHERE epoch=? AND assigned=0 AND (deadline IS NULL OR deadline>?))`,...KEYS.map(k=>v[k]),me.id,live.epoch,Date.now());
  return count(r)?good({message:'报名信息已更新。'}):bad('该昵称可能已被用，或报名已截止。');
 }
 if(a==='submitFeedback'){
  if(!live.assigned)return bad('分配完成后才能填写。');
  const fields=[text(d.receivedTime,40),text(d.receivedContent,800),text(d.guess,36)];
  await run('UPDATE people SET received_time=?,received_content=?,guess=? WHERE id=? AND EXISTS(SELECT 1 FROM round_state WHERE epoch=? AND revealed=0)',...fields,me.id,live.epoch);
  return live.revealed?bad('本轮已揭晓。'):good({message:'已保存。'});
 }
 const mineTarget=me.target?await pBy(me.target):null;
 if(a==='query')return mineTarget?good(Object.fromEntries(['address','diet','time','categories','remarks','wishlist'].map(k=>[k,mineTarget[k]]))):bad('还没有分配。');
 if(!live.assigned)return fail('配对后才能聊天。');
 const side=d.side??'sending', incoming=side==='received'?await one('SELECT * FROM people WHERE target=?',me.id):null;
 const giver=side==='received'?incoming:me, recipient=side==='received'?me:mineTarget;
 if(a==='getInbox'){
  const rows=await all('SELECT id,body,at,read_at FROM messages WHERE to_id=? ORDER BY at DESC LIMIT 100',me.id);
  return good({messages:rows.map(r=>({msgId:r.id,content:r.body,time:shortTime(r.at),isRead:!!r.read_at,isReply:false}))});
 }
 if(a==='markRead'){await run('UPDATE messages SET read_at=? WHERE to_id=? AND read_at IS NULL',now,me.id);return good();}
 if(!['received','sending'].includes(side)||!giver||!recipient)return fail('这边还没有配对。');
 const receiver=giver.id===me.id?recipient:giver;
 if(a==='chatList'){
  const rows=await all('SELECT * FROM messages WHERE giver=? AND recipient=? ORDER BY at DESC,id DESC LIMIT 100',giver.id,recipient.id);
  return good({chatVersion:1,unread:rows.filter(x=>x.to_id===me.id&&!x.read_at).length,messages:rows.reverse().map(r=>({id:r.id,mine:r.from_id===me.id,kind:r.kind,text:r.body,time:shortTime(r.at),unread:r.to_id===me.id&&!r.read_at}))});
 }
 if(a==='chatRead'){
  const last=await one('SELECT at FROM messages WHERE id=? AND giver=? AND recipient=?',text(d.after,45),giver.id,recipient.id);
  if(last)await run('UPDATE messages SET read_at=? WHERE to_id=? AND giver=? AND recipient=? AND at<=? AND read_at IS NULL',now,me.id,giver.id,recipient.id,last.at);
  return good({chatVersion:1});
 }
 let kind=text(d.kind,20)||'text', body=text(d.text??d.content,800),nonce=text(d.nonce,60)||uid();
 if(a==='replyMessage')return fail('请在匿名聊天中回复。');
 if(a==='remind')kind=['','preparing','ordered','onway'][Number(d.remindType)];
 if(kind!=='text'){
  if(!Object.hasOwn(phases,kind)||(kind==='received')!==(side==='received'))return fail('在对应聊天里更新进度。');
  body=phases[kind];
 }
 if(!body||!/^[-A-Za-z0-9]{18,60}$/.test(nonce))return fail('消息为空或格式不对。');
 if(kind==='received')nonce='receipt-'+await digest(key,giver.id+'|'+recipient.id);
 const prior=await one('SELECT id FROM messages WHERE from_id=? AND nonce=?',me.id,nonce);
 if(prior)return good({chatVersion:1,id:prior.id,message:'已发送。'});
 if(kind!=='text'){const p=await one('SELECT id FROM messages WHERE from_id=? AND giver=? AND recipient=? AND kind=?',me.id,giver.id,recipient.id,kind);if(p)return good({chatVersion:1,id:p.id});}
 const last=await one('SELECT MAX(at) AS last FROM messages WHERE from_id=?',me.id);
 if(last?.last&&now-last.last<1000)return fail('发得有点快。');
 const id=uid(),m=mail(live,receiver.email,kind,side==='sending'?'received':'sending',receiver.id,id);
 const result=await db.batch([q('INSERT OR IGNORE INTO messages(id,giver,recipient,from_id,to_id,kind,body,at,nonce) VALUES(?,?,?,?,?,?,?,?,?)',id,giver.id,recipient.id,me.id,receiver.id,kind,body,now,nonce),m]);
 if(!count(result[0]))return fail('这条消息已提交，请刷新。');
 return good({chatVersion:1,id,email:env.MAIL_RELAY?'pending':'failed',message:'已发送。'});
}
async function readBody(request){
 if(Number(request.headers.get('Content-Length')??0)>20000)throw Error('size');
 const reader=request.body?.getReader();if(!reader)throw Error('empty');
 const dec=new TextDecoder('utf-8',{fatal:true});let size=0,s='';
 try{while(true){const {done,value}=await reader.read();if(done)return JSON.parse(s+dec.decode());size+=value.byteLength;if(size>20000){await reader.cancel();throw Error('size')}s+=dec.decode(value,{stream:true})}}finally{reader.releaseLock()}
}
async function relaySend(env,value){
 if(!env.MAIL_RELAY||!env.MAIL_SECRET)return {success:false,disabled:true};
 const appUrl=new URL(env.MAIL_RELAY);
 if(appUrl.protocol!=='https:'||appUrl.hostname!=='script.google.com'||!/^\/macros\/s\/[^/]+\/exec$/.test(appUrl.pathname))return {success:false};
 const payload=JSON.stringify({...value,at:Date.now()});
 const body=JSON.stringify({action:'v2Mail',payload,signature:await digest(env.MAIL_SECRET,payload)});
 const signal=AbortSignal.timeout(25000);
 try{
  let r=await fetch(appUrl,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body,signal,redirect:'manual'});
  if([302,303].includes(r.status)){
   const u=new URL(r.headers.get('Location')||'',appUrl);
   if(u.protocol!=='https:'||u.hostname!=='script.googleusercontent.com'||u.pathname!=='/macros/echo'||u.username||u.password||u.port)return {success:false};
   r=await fetch(u,{method:'GET',signal,redirect:'manual'});
  }
  return r.ok?await r.json():{success:false};
 }catch(_){return {success:false};}
}
async function flushMail(env){
 if(!env.MAIL_RELAY||!env.MAIL_SECRET)return;
 const db=env.BOX;
 let n=0;
 const cutoff=Date.now()+21000;
 async function drain(){while(n++<24&&Date.now()<cutoff){
  const now=Date.now();
  const m=await db.prepare(`UPDATE mail_outbox
   SET status='sending',attempts=attempts+1,next_at=?
   WHERE id=(SELECT m.id FROM mail_outbox m JOIN round_state r ON r.epoch=m.epoch WHERE m.status IN ('pending','sending') AND m.next_at<=? AND m.attempts<4 ORDER BY m.rowid LIMIT 1)
   RETURNING id,epoch,to_email,side,kind,attempts,recipient_id,message_id`).bind(now+120000,now).first();
  if(!m)break;
  const person=m.recipient_id?await db.prepare('SELECT nickname FROM people WHERE id=?').bind(m.recipient_id).first():null;
  const msg=['text','onway'].includes(m.kind)&&m.message_id?await db.prepare('SELECT body,at,kind FROM messages WHERE id=? AND to_id=?').bind(m.message_id,m.recipient_id).first():null;
  const receiptUrl=m.kind==='onway'&&msg?.kind==='onway'?await receiptLink(env.BOX_KEY,m.message_id,msg.at):null;
  const ok=await relaySend(env,{id:m.id,to:m.to_email,side:m.side,kind:m.kind,...(person?.nickname?{recipientNickname:person.nickname}:{}),...(m.kind==='text'&&msg?.kind==='text'?{messageText:msg.body}:{}),...(receiptUrl?{receiptUrl}:{})});
  if(ok.success){
   await db.prepare("UPDATE mail_outbox SET status='sent',to_email='',recipient_id='',message_id='' WHERE id=?").bind(m.id).run();
  }else if(m.attempts>=4){
   await db.prepare("UPDATE mail_outbox SET status='failed',to_email='',recipient_id='',message_id='' WHERE id=?").bind(m.id).run();
  }else{
   await db.prepare("UPDATE mail_outbox SET status='pending',next_at=? WHERE id=?").bind(now+(m.attempts*60000),m.id).run();
  }
 }}
 await Promise.all(Array.from({length:4},drain));
}
async function deadlineCallback(d,env){
 if(!env.MAIL_SECRET||typeof d.payload!=='string'||d.payload.length>200||typeof d.signature!=='string'||!equal(await digest(env.MAIL_SECRET,d.payload),d.signature))return bad('未授权。');
 let payload;try{payload=JSON.parse(d.payload);}catch(_){return bad('格式无效。');}
 if(payload?.kind!=='deadline'||!Number.isSafeInteger(payload.deadline)||payload.deadline<=0||!Number.isSafeInteger(payload.at)||Math.abs(Date.now()-payload.at)>180000)return bad('请求已过期或格式无效。');
 return app({action:'clock'},env,'schedule',payload.deadline);
}
export {app,choosePairs,relaySend,flushMail,deadlineCallback,receiptLink};
export default {async fetch(request,env,ctx){
 const url=new URL(request.url);
 if(url.pathname!=='/api/box')return env.ASSETS.fetch(request);
 if(request.method!=='POST')return apiResponse(bad('请使用 POST。'),405);
 const origin=request.headers.get('Origin');if(origin&&origin!==url.origin)return apiResponse(bad('请从盲盒网页打开。'),403);
 try{const d=await readBody(request);if(!d||typeof d.action!=='string')return apiResponse(bad('不支持此请求。'),400);const result=d.action==='deadlineCallback'?await deadlineCallback(d,env):await app(d,env,request.headers.get('CF-Connecting-IP')??'');
  if(ctx?.waitUntil&&env.MAIL_RELAY&&env.MAIL_SECRET){
    if(result.success&&url.hostname==='gift-exchange-box.pages.dev'&&['setDeadline','cancelDeadline','reset'].includes(d.action)){
      ctx.waitUntil(relaySend(env,{kind:d.action==='setDeadline'?'schedule':'cancel',deadline:result.deadline?Date.parse(result.deadline):null}).catch(()=>{}));
    }
    if(result.success&&['assign','chatPost','remind','sendMessage','confirmReceipt','deadlineCallback','getFeedback','getList'].includes(d.action)){
      ctx.waitUntil(flushMail(env).catch(()=>{}));
    }
  }
  return apiResponse(result);}
 catch(_){return apiResponse(bad('服务暂时没回，请稍后重试。'),503);}
}};
