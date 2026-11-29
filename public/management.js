(() => {
  if(document.body.dataset.page!=='management')return;
  const $=id=>document.getElementById(id),T=(key,values)=>window.I18n.t(key,values);
  const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
  let inventory=[],inventoryLoaded=false,inventoryLoading=false;
  let me,jobTokens=[],createdToken=null,customSources=[],customToken=null,quotaSources=[],devices=[],slurmSources=[],users=[],installation=null,action=null,loading=false;
  async function api(path,method='GET',body){
    const response=await fetch(path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store'});
    if(response.status===401){location.replace('/');throw Error('请重新登录');}
    const result=await response.json();if(!response.ok)throw Error(result.error||'操作失败');return result;
  }
  function message(error){const e=$('page-message');e.hidden=!error;if(error)window.I18n.bind(e,error.message||error);}
  function button(text,callback,cls='small-button'){
    const b=node('button',cls,T(text));b.type='button';b.addEventListener('click',callback);return b;
  }
  function renderDevices(){
    const root=document.createDocumentFragment();
    if(!devices.length)root.append(node('p','device-empty',T('还没有设备。添加第一台 GPU 服务器开始监控。')));
    for(const d of devices){
      const card=node('article','device-card'),head=node('div','section-heading');
      head.append(node('h2','',d.name),node('span','badge device-status '+d.status,T({online:'在线',offline:'离线',waiting:'待接入',error:'采集异常'}[d.status]||'待接入')));
      const meta=node('div','device-meta');meta.append(node('span','',T('GPU 数量：{count}',{count:d.gpuCount})),node('span','',d.enrolled?T('已注册上报端'):T('等待安装')));
      const actions=node('div','device-actions');
      if(d.recovery)actions.append(button('一键恢复',()=>openRecovery(d.name,d.recovery),'primary'));
      actions.append(button(d.enrolled?'重新生成安装链接':'生成安装链接',()=>openAction({title:'生成安装链接',description:'新链接会替换旧链接。重新安装成功后，旧上报凭据才会失效。',boot:true,run:async()=>showInstall(d.name,await api('/api/devices/'+encodeURIComponent(d.id)+'/install','POST',{boot:$('action-boot').checked}))})),
        button('重命名',()=>openAction({title:'重命名',label:'设备名称',value:d.name,run:async value=>api('/api/devices/'+encodeURIComponent(d.id),'PATCH',{name:value})})),
        button('移除设备',()=>openAction({title:'移除设备',description:'移除后会撤销上报凭据并删除中心快照。远端进程需要自行停止。',run:async()=>api('/api/devices/'+encodeURIComponent(d.id),'DELETE')}),'small-button danger'));
      const addresses=node('div','device-addresses');
      for(const n of Array.isArray(d.network)?d.network:[]){
        const row=node('div','device-address'+(n.up===false?' down':''));
        row.append(node('span','device-iface',n.name));
        for(const ip of [...n.ipv4,...n.ipv6]){const code=node('code','',ip);code.title=T('点击复制 IP');code.addEventListener('click',()=>navigator.clipboard?.writeText(ip).then(()=>{code.textContent=T('已复制');setTimeout(()=>code.textContent=ip,1200);}).catch(()=>{}));row.append(code);}
        addresses.append(row);
      }
      card.append(head,meta);if(addresses.childElementCount)card.append(addresses);card.append(actions);root.append(card);
    }
    $('device-list').replaceChildren(root);
  }
  function renderSlurm(){
    const root=document.createDocumentFragment();
    if(!slurmSources.length)root.append(node('p','device-empty',T('还没有 Slurm 节点。添加一个登录节点开始采集队列。')));
    for(const s of slurmSources){
      const card=node('article','device-card'),head=node('div','section-heading');
      head.append(node('h2','',s.name),node('span','badge device-status '+s.status,T({online:'在线',offline:'离线',waiting:'待接入',error:'采集异常'}[s.status]||'待接入')));
      const meta=node('div','device-meta');
      meta.append(node('span','',T('采集账号：{user}',{user:s.collectorUser})),
        node('span','',T(s.scope==='visible'?'账号可见队列':'仅自己的作业')),
        node('span','',T('每 {seconds} 秒采集',{seconds:s.intervalSeconds})),
        node('span','',s.enrolled?T('已注册采集器'):T('等待安装')));
      const actions=node('div','device-actions');
      if(s.recovery)actions.append(button('一键恢复',()=>openRecovery(s.name,s.recovery),'primary'));
      actions.append(button(s.enrolled?'重新生成安装命令':'生成安装命令',()=>openAction({title:'生成 Slurm 安装命令',description:'新命令会替换旧凭据；重新安装成功后旧采集凭据才会失效。',run:async()=>showInstall(s.name,await api('/api/slurm-sources/'+encodeURIComponent(s.id)+'/install','POST',{}))})),
        button('重命名',()=>openAction({title:'重命名',label:'Slurm 名称',value:s.name,run:async value=>api('/api/slurm-sources/'+encodeURIComponent(s.id),'PATCH',{name:value})})),
        button('移除节点',()=>openAction({title:'移除 Slurm 节点',description:'移除后会撤销采集凭据并删除中心快照。远端采集进程需要自行停止。',run:async()=>api('/api/slurm-sources/'+encodeURIComponent(s.id),'DELETE')}),'small-button danger'));
      card.append(head,meta,actions);root.append(card);
    }
    $('slurm-list').replaceChildren(root);
  }
  function renderUsers(){
    const root=document.createDocumentFragment();
    for(const u of users){
      const row=node('tr');row.append(node('td','',u.username),node('td','',T(u.role==='admin'?'管理员':'普通用户')),node('td','',T(u.disabled?'已停用':'已启用')));
      const cell=node('td');
      if(u.id!==me.id)cell.append(button(u.disabled?'启用':'停用',()=>openAction({title:u.disabled?'启用用户':'停用用户',description:'停用会立即撤销登录会话、安装链接并暂停接收其设备上报。',run:async()=>api('/api/users/'+u.id,'PATCH',{disabled:!u.disabled})})));
      cell.append(button('重置密码',()=>openAction({title:'重置密码',label:'新密码（至少 12 个字符）',password:true,description:'重置后该用户需要重新登录。请通过私密渠道告知新密码。',run:async value=>{await api('/api/users/'+u.id,'PATCH',{password:value});if(u.id===me.id)location.replace('/');}})));
      row.append(cell);root.append(row);
    }
    $('user-list').replaceChildren(root);
  }
  function renderInventory(){
    const rows=document.createDocumentFragment();
    for(const d of inventory){
      const row=node('tr');row.append(node('td','',d.username),node('td','',d.name),node('td','',d.gpuModels.length?d.gpuModels.join(' / '):T('尚无型号信息')));rows.append(row);
    }
    if(!inventory.length){const row=node('tr'),cell=node('td','muted',T('暂无已添加的设备'));cell.colSpan=3;row.append(cell);rows.append(row);}
    $('inventory-list').replaceChildren(rows);
  }
  async function loadInventory(){
    if(me?.role!=='admin'||inventoryLoading)return;
    inventoryLoading=true;$('refresh-inventory').disabled=true;
    try{inventory=(await api('/api/users/devices')).devices;inventoryLoaded=true;renderInventory();}
    catch(error){message(error);}finally{inventoryLoading=false;$('refresh-inventory').disabled=false;}
  }
  $('refresh-inventory').addEventListener('click',loadInventory);
  async function load(){
    if(loading)return;loading=true;
    try{
      if(!me){me=(await api('/api/me')).user;$('identity').textContent=me.username;$('users-section').hidden=me.role!=='admin';}
      devices=(await api('/api/devices')).devices;renderDevices();
      slurmSources=(await api('/api/slurm-sources')).sources;renderSlurm();
      customSources=(await api('/api/custom-sources')).sources;renderCustom();
      quotaSources=(await api('/api/quota-sources')).sources;renderQuotas();
      jobTokens=(await api('/api/job-tokens')).tokens;renderTokens();
      if(me.role==='admin'){users=(await api('/api/users')).users;renderUsers();if(!inventoryLoaded)await loadInventory();}
    }catch(error){message(error);}finally{loading=false;}
  }
  const customStatus={online:'在线',offline:'离线',waiting:'待接入',error:'异常',warning:'警告'};
  function renderCustom(){
    const root=document.createDocumentFragment();
    if(!customSources.length)root.append(node('p','device-empty',T('还没有自定义接口。')));
    for(const s of customSources){
      const card=node('article','device-card'),head=node('div','section-heading');
      head.append(node('h2','',s.name),node('span','badge device-status '+s.status,T(customStatus[s.status]||'待接入')));
      const meta=node('div','device-meta');
      meta.append(node('code','',s.prefix+'…'));
      if(s.title)meta.append(node('span','',s.title));
      meta.append(node('span','',s.receivedAt?T('最近上报：{time}',{time:new Date(s.receivedAt).toLocaleString(window.I18n.locale())}):T('等待首次上报')));
      const actions=node('div','device-actions');
      actions.append(button('重新生成密钥',()=>openAction({title:'重新生成密钥',description:'旧密钥立即失效，推送脚本需要换成新密钥。',run:async()=>showCustomToken(await api('/api/custom-sources/'+encodeURIComponent(s.id)+'/token','POST',{}))})),
        button('重命名',()=>openAction({title:'重命名',label:'接口名称',value:s.name,run:async value=>api('/api/custom-sources/'+encodeURIComponent(s.id),'PATCH',{name:value})})),
        button('删除接口',()=>openAction({title:'删除接口',description:'删除后密钥失效，中心快照一并删除。推送脚本需要自行停止。',run:async()=>api('/api/custom-sources/'+encodeURIComponent(s.id),'DELETE')}),'small-button danger'));
      card.append(head,meta,actions);root.append(card);
    }
    $('custom-list').replaceChildren(root);
  }
  function showCustomToken(result){
    customToken=result.source.token;const url=result.ingestUrl;
    $('custom-token-title').textContent=result.source.name;
    $('custom-token-command').value=`URL: ${url}\nToken: ${customToken}\n\ncurl -fsS ${url} \\\n  -H 'Authorization: Bearer ${customToken}' -H 'Content-Type: application/json' \\\n  -d '{"version":1,"collectedAt":'$(date +%s)000',"metrics":[{"key":"hello","label":"Hello","value":42}]}'`;
    $('copy-custom-command').textContent=T('复制示例');$('copy-custom-token').textContent=T('仅复制密钥');
    $('custom-token-dialog').showModal();
  }
  function renderQuotas(){
    const list=$('quota-list'); if(!list)return;
    const root=document.createDocumentFragment();
    if(!quotaSources.length)root.append(node('p','device-empty',T('还没有订阅用量源。')));
    for(const s of quotaSources){
      const card=node('article','device-card'),head=node('div','section-heading');
      head.append(node('h2','',s.name),node('span','badge device-status '+s.status,T(customStatus[s.status]||'待接入')));
      const meta=node('div','device-meta');
      meta.append(node('code','',s.prefix+'…'));
      if(s.provider)meta.append(node('span','',s.provider+(s.plan?' · '+s.plan:'')));
      meta.append(node('span','',s.receivedAt?T('最近上报：{time}',{time:new Date(s.receivedAt).toLocaleString(window.I18n.locale())}):T('等待首次上报')));
      const actions=node('div','device-actions');
      actions.append(button('重新生成密钥',()=>openAction({title:'重新生成密钥',description:'旧密钥立即失效，推送脚本需要换成新密钥。',run:async()=>showQuotaToken(await api('/api/quota-sources/'+encodeURIComponent(s.id)+'/token','POST',{}))})),
        button('重命名',()=>openAction({title:'重命名',label:'订阅名称',value:s.name,run:async value=>api('/api/quota-sources/'+encodeURIComponent(s.id),'PATCH',{name:value})})),
        button('删除订阅',()=>openAction({title:'删除订阅',description:'删除后密钥失效，中心快照与历史曲线一并删除。采集脚本需要自行停止。',run:async()=>api('/api/quota-sources/'+encodeURIComponent(s.id),'DELETE')}),'small-button danger'));
      card.append(head,meta,actions);root.append(card);
    }
    list.replaceChildren(root);
  }
  function showQuotaToken(result){
    customToken=result.source.token;const url=result.ingestUrl;
    $('custom-token-title').textContent=result.source.name;
    const resets=Date.now()+3*3600000;
    $('custom-token-command').value=`URL: ${url}\nToken: ${customToken}\n\ncurl -fsS ${url} \\\n  -H 'Authorization: Bearer ${customToken}' -H 'Content-Type: application/json' \\\n  -d '{"version":1,"collectedAt":'$(date +%s)000',"provider":"antigravity","plan":"Ultra","windows":[{"key":"session_5h","label":"5h 窗口","usedPercent":42,"windowSeconds":18000,"resetsAt":${resets}}]}'`;
    $('copy-custom-command').textContent=T('复制示例');$('copy-custom-token').textContent=T('仅复制密钥');
    $('custom-token-dialog').showModal();
  }
  function openAction(value){
    action=value;$('action-title').textContent=T(value.title);$('action-description').textContent=value.description?T(value.description):'';
    $('action-input-label').hidden=!value.label;$('action-label').textContent=value.label?T(value.label):'';
    const input=$('action-input');input.type=value.password?'password':'text';input.value=value.value||'';input.required=!!value.label;input.minLength=value.password?12:1;input.maxLength=value.password?256:80;
    $('action-boot-label').hidden=!value.boot;$('action-boot').checked=false;
    $('action-form').querySelector('.error').textContent='';$('action-dialog').showModal();
  }
  function openRecovery(name,command){
    $('recovery-device').textContent=name;
    $('recovery-command').value=command||'';
    $('recovery-dialog').querySelector('.error').textContent='';
    $('recovery-dialog').showModal();
  }
  function renderTokens(){
    const list=$('job-token-list');
    if(!jobTokens.length){list.replaceChildren(node('p','muted token-empty',T('还没有密钥。')));return;}
    list.replaceChildren(...jobTokens.map(t=>{
      const row=node('div','token-row');
      const app=t.scope==='read',name=node('strong','',t.name);
      if(app)name.append(' ',node('span','badge',T('只读')));
      row.append(name,node('code','',t.prefix+'…'),node('span','muted',new Date(t.createdAt).toLocaleDateString(window.I18n.locale())),
        button('撤销',()=>openAction({title:'撤销密钥',description:app?'该 Mac 应用将需要重新登录。':'使用该密钥的 agent 将无法再上报训练任务。已记录的任务保留。',run:async()=>api('/api/job-tokens/'+encodeURIComponent(t.id),'DELETE')}),'small-button danger'));
      return row;
    }));
  }
  function showToken(result){
    createdToken=result.token;const origin=location.origin;
    $('token-title').textContent=result.name;
    $('token-command').value=T('请读取 {url} 并按说明安装 gpu-jobs skill。然后在每台要跑训练的 GPU 主机上用这条命令配置密钥：',{url:origin+'/skill'})+`\n\nprintf '%s\\n' '${result.token}' | ~/.local/bin/gpujob login --url ${origin}`;
    $('copy-token-command').textContent=T('复制给 agent');$('copy-token').textContent=T('仅复制密钥');
    $('token-dialog').showModal();
  }
  $('skill-url').textContent=location.origin+'/skill';
  $('skill-url').addEventListener('click',()=>navigator.clipboard?.writeText(location.origin+'/skill').then(()=>{$('skill-url').textContent=T('已复制');setTimeout(()=>$('skill-url').textContent=location.origin+'/skill',1200);}).catch(()=>{}));
  $('add-job-token').addEventListener('click',()=>openAction({title:'创建密钥',label:'密钥名称',value:'agent',run:async value=>showToken((await api('/api/job-tokens','POST',{name:value})).token)}));
  const copyFrom=(id,value)=>navigator.clipboard?.writeText(value).then(()=>{$(id).textContent=T('已复制');}).catch(()=>{});
  $('copy-token-command').addEventListener('click',()=>copyFrom('copy-token-command',$('token-command').value));
  $('copy-token').addEventListener('click',()=>copyFrom('copy-token',createdToken||''));
  $('add-custom').addEventListener('click',()=>openAction({title:'创建接口',label:'接口名称',value:'',run:async value=>showCustomToken(await api('/api/custom-sources','POST',{name:value}))}));
  $('add-quota')?.addEventListener('click',()=>openAction({title:'添加订阅',label:'订阅名称',value:'',run:async value=>showQuotaToken(await api('/api/quota-sources','POST',{name:value}))}));
  $('copy-custom-command').addEventListener('click',()=>copyFrom('copy-custom-command',$('custom-token-command').value));
  $('copy-custom-token').addEventListener('click',()=>copyFrom('copy-custom-token',customToken||''));
  $('custom-token-dialog').addEventListener('close',()=>{customToken=null;$('custom-token-command').value='';});
  $('token-dialog').addEventListener('close',()=>{createdToken=null;$('token-command').value='';});
  function showInstall(name,result){
    installation=result;$('copy-command').textContent=T('复制安装命令');$('copy-link').textContent=T('复制安装链接');$('install-device').textContent=name;$('install-command').value=result.command;
    $('install-expiry').textContent=T('过期时间：{time}',{time:new Date(result.expiresAt).toLocaleString(window.I18n.locale())});
    $('install-dialog').querySelector('.error').textContent='';$('install-dialog').showModal();
  }
  async function submit(form,run){
    const b=form.querySelector('button:not([type=button]):last-child')||form.querySelector('.primary');
    if(b.disabled)return;b.disabled=true;
    const errorNode=form.querySelector('.error');if(errorNode)errorNode.textContent='';
    try{await run();message(null);}catch(error){if(errorNode&&(!form.closest('dialog')||form.closest('dialog').open))window.I18n.bind(errorNode,error.message);else message(error);}
    finally{b.disabled=false;inventoryLoaded=false;await load();}
  }
  for(const b of document.querySelectorAll('.close-dialog'))b.addEventListener('click',()=>b.closest('dialog').close());
  $('install-dialog').addEventListener('close',()=>{installation=null;$('install-command').value='';});
  $('recovery-dialog').addEventListener('close',()=>{$('recovery-command').value='';$('copy-recovery').textContent=T('复制恢复命令');});
  $('add-device').addEventListener('click',()=>{$('device-form').reset();$('device-form').querySelector('.error').textContent='';$('device-dialog').showModal();});
  $('device-form').addEventListener('submit',event=>{event.preventDefault();submit(event.currentTarget,async()=>{
    const form=new FormData(event.currentTarget),d=(await api('/api/devices','POST',{name:form.get('name')})).device;
    $('device-dialog').close();showInstall(d.name,await api('/api/devices/'+d.id+'/install','POST',{boot:form.get('boot')==='on'}));
  });});
  $('action-form').addEventListener('submit',event=>{event.preventDefault();submit(event.currentTarget,async()=>{const current=action;await current.run($('action-input').value);$('action-dialog').close();});});
  $('add-slurm').addEventListener('click',()=>{$('slurm-form').reset();$('slurm-form').querySelector('.error').textContent='';$('slurm-dialog').showModal();});
  $('slurm-form').addEventListener('submit',event=>{event.preventDefault();const form=event.currentTarget;submit(form,async()=>{
    const data=Object.fromEntries(new FormData(form)),s=(await api('/api/slurm-sources','POST',data)).source;
    form.reset();$('slurm-dialog').close();showInstall(s.name,await api('/api/slurm-sources/'+encodeURIComponent(s.id)+'/install','POST',{}));
  });});
  $('add-user').addEventListener('click',()=>{$('user-form').reset();$('user-form').querySelector('.error').textContent='';$('user-dialog').showModal();});
  $('user-form').addEventListener('submit',event=>{event.preventDefault();const form=event.currentTarget;submit(form,async()=>{await api('/api/users','POST',Object.fromEntries(new FormData(form)));form.reset();$('user-dialog').close();});});
  $('password-form').addEventListener('submit',event=>{event.preventDefault();submit(event.currentTarget,async()=>{await api('/api/me/password','POST',Object.fromEntries(new FormData(event.currentTarget)));location.replace('/');});});
  for(const [id,key] of [['copy-command','command'],['copy-link','url']])$(id).addEventListener('click',async()=>{
    if(!installation)return;
    try{await navigator.clipboard.writeText(installation[key]);$(id).textContent=T('已复制');}
    catch{window.I18n.bind($('install-dialog').querySelector('.error'),'无法自动复制，请手动选择并复制安装命令');$('install-command').focus();$('install-command').select();}
  });
  $('copy-recovery').addEventListener('click',async()=>{
    const field=$('recovery-command');
    try{await navigator.clipboard.writeText(field.value);$('copy-recovery').textContent=T('已复制');}
    catch{window.I18n.bind($('recovery-dialog').querySelector('.error'),'无法自动复制，请手动选择并复制恢复命令');field.focus();field.select();}
  });
  $('sign-out').addEventListener('click',async()=>{try{await api('/api/logout','POST',{});location.replace('/');}catch(error){message(error);}});
  document.addEventListener('ui-language',()=>{renderDevices();renderSlurm();renderCustom();renderQuotas();if(me?.role==='admin'){renderUsers();renderInventory();}if(installation)$('install-expiry').textContent=T('过期时间：{time}',{time:new Date(installation.expiresAt).toLocaleString(window.I18n.locale())});});
  load();setInterval(load,15000);
})();
