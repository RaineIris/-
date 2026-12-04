(() => {
  const by=id=>document.getElementById(id), panel=by('bb-chat'), log=by('bb-messages'), form=by('bb-compose'), input=by('bb-input'), status=by('bb-status');
  const roles=['sending','received'], selected=new URLSearchParams(location.search).get('chat');
  const phases={preparing:'准备点单',ordered:'已下单',onway:'骑手已取货',received:'已收到'};
  let side=roles.includes(selected)?selected:'sending', ctx=null, generation=0, busy=false, timer=0, loading=false;
  const cache={}, lastRead={}, drafts={sending:'',received:''};
  function visible(){return ctx&&!document.hidden&&by('query').classList.contains('active')&&panel.getBoundingClientRect().height>0}
  async function call(action,scope,fields={}){
    const res=await fetch(API_URL,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({action,nickname:scope.name,password:scope.pwd,...fields}),signal:AbortSignal.timeout(10000),cache:'no-store'});
    if(!res.ok)throw Error('连接失败');return res.json();
  }
  function render(){
    const data=cache[side], messages=data?.messages??[];
    for(const tab of panel.querySelectorAll('[data-bb-side]')){
      tab.setAttribute('aria-pressed',String(tab.dataset.bbSide===side));
      const badge=tab.querySelector('i'),num=cache[tab.dataset.bbSide]?.unread??0;
      badge.hidden=!num;badge.textContent=num>99?'99+':String(num);
    }
    const keys=side+':'+(data?.message??'')+':'+messages.map(m=>m.id).join(',');
    if(log.dataset.keys!==keys){
      const isSame=log.dataset.side===side,nearEnd=log.scrollHeight-log.scrollTop-log.clientHeight<48;
      const scrollBefore=log.scrollTop;
      log.replaceChildren();log.dataset.keys=keys;log.dataset.side=side;
      if(!messages.length){
        const empty=document.createElement('p');empty.className='bb-empty';empty.textContent=data?.message??'还没有消息';log.append(empty);
      }
      for(const msg of messages){
        const bubble=document.createElement('div');bubble.className='bb-message '+(msg.mine?'mine ':'')+(msg.kind==='text'?'':'progress');
        bubble.textContent=msg.kind==='text'?msg.text:(msg.mine?'你：':'对方：')+msg.text;
        if(msg.time){const date=document.createElement('time');date.textContent=msg.time;bubble.append(date)}
        log.append(bubble);
      }
      log.scrollTop=!isSame||nearEnd?log.scrollHeight:scrollBefore;
    }
    const buttons=by('bb-progress');buttons.replaceChildren();
    for(const kind of side==='sending'?['preparing','ordered','onway']:['received']){
      const btn=document.createElement('button');btn.type='button';btn.textContent=phases[kind];btn.dataset.bbProgress=kind;
      btn.disabled=busy||!data?.success||messages.some(m=>m.mine&&m.kind===kind);buttons.append(btn);
    }
    form.querySelector('button').disabled=busy||!data?.success;
  }
  async function load(which,scope,track=true){
    const data=await call('chatList',scope,{side:which});
    if(ctx!==scope)return data;
    cache[which]=data;
    if(track&&data.success&&which===side&&visible()&&data.unread){
      const end=data.messages?.at(-1)?.id;
      if(end&&lastRead[which]!==end){lastRead[which]=end;call('chatRead',scope,{side:which,after:end}).then(result=>{if(ctx===scope&&result.success&&cache[which]===data){data.unread=0;render()}}).catch(()=>{if(ctx===scope)delete lastRead[which]})}
    }
    return data;
  }
  async function tick(both=false){
    if(!visible()||loading||busy)return;
    const scope=ctx;loading=true;
    try{
      await load(side,scope);
      const other=side==='sending'?'received':'sending';
      if(both||Date.now()-scope.checkedOther>19000){scope.checkedOther=Date.now();await load(other,scope,false)}
      if(ctx===scope)render();
    }catch(_){if(ctx===scope)status.textContent='暂时没连上，稍后会重试。'}
    finally{if(ctx===scope)loading=false}
  }
  window.bbChatClose=()=>{
    ctx=null;++generation;clearInterval(timer);panel.hidden=true;by('bb-old').hidden=false;loading=false;busy=false;input.value='';
    for(const key of roles){delete cache[key];delete lastRead[key];drafts[key]=''}
  };
  window.bbChatOpen=async(name,pwd)=>{
    window.bbChatClose();
    const scope={name,pwd,checkedOther:0,id:generation};ctx=scope;
    status.textContent='';
    try{
      const result=await load(side,scope,false);
      if(ctx!==scope)return true;
      if(result?.chatVersion!==1){window.bbChatClose();return false;}
      panel.hidden=false;by('bb-old').hidden=true;render();
      if(roles.includes(selected))panel.scrollIntoView({block:'start'});
      timer=setInterval(tick,6000);void tick(true);return true;
    }catch(_){if(ctx===scope){window.bbChatClose();by('bb-old').hidden=false}return false;}
  };
  async function post(kind){
    if(!ctx||busy)return;
    const scope=ctx,which=side,text=input.value.trim();
    if(kind==='text'&&!text)return;
    busy=true;status.textContent='发送中…';render();
    const nonce=crypto.randomUUID();
    try{
      const data=await call('chatPost',scope,{side:which,kind,text,nonce});
      if(ctx!==scope)return;
      if(!data.success){status.textContent=data.message??'这条没发出去';return}
      if(kind==='text'){drafts[which]='';if(which===side)input.value=''}
      status.textContent=data.email==='failed'?'已发到聊天，邮件通知没发出。':'';
      await load(which,scope);
      if(which===side){render();log.scrollTop=log.scrollHeight}
    }catch(_){if(ctx===scope)status.textContent='没收到发送结果，先看看聊天记录再重试。';}
    finally{if(ctx===scope){busy=false;render();void tick()}}
  }
  panel.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button||!ctx)return;
    if(button.dataset.bbSide&&button.dataset.bbSide!==side){
      drafts[side]=input.value;side=button.dataset.bbSide;input.value=drafts[side];status.textContent='';render();void tick();
    }
    else if(button.dataset.bbProgress)void post(button.dataset.bbProgress);
  });
  form.addEventListener('submit',event=>{event.preventDefault();void post('text')});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void tick(true)});
})();
