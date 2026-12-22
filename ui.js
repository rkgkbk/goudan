const $=s=>document.querySelector(s)
let last='',timer
async function api(name,args={}){
 const res=await fetch('/admin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,args})})
 if(!res.ok)throw Error(await res.text())
 return res.json()
}
function el(tag,text,cls=''){
 const node=document.createElement(tag)
 node.className=cls;node.textContent=text;return node
}
function local(iso){
 return new Date(iso).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
}
function meter(title,w){
 const box=el('div','','meter'+(w&&w.remainingPercent<=15?' low':''))
 const line=el('div','','flex between')
 line.append(el('span',title+'剩余','mut'),el('strong',w?w.remainingPercent+'%':'—'))
 box.append(line)
 if(w){
  const bar=el('progress','');bar.max=100;bar.value=w.remainingPercent
  bar.setAttribute('aria-label',title+'剩余百分比');box.append(bar)
 }
 box.append(el('small',w?.resetsAt?local(w.resetsAt)+' 重置':'未提供重置时间'))
 return box
}
const dispatchSwitch=$('#autoDispatch')
let dispatchSaving=false
dispatchSwitch.onchange=async()=>{
 const enabled=dispatchSwitch.checked
 dispatchSaving=dispatchSwitch.disabled=true
 try{
  const result=await api('set_auto_dispatch',{enabled})
  if(result.autoDispatch!==enabled)throw Error('自动派工设置未保存')
 }catch(e){dispatchSwitch.checked=!enabled;alert(e.message)}
 finally{dispatchSaving=false;last='';await refresh()}
}
const picker=$('#model')
let saving=false
function renderModels({models,defaultModel}){
 if(saving)return
 if(!Array.isArray(models)){
  picker.replaceChildren(el('option','后台待更新'))
  picker.disabled=true
  return
 }
 picker.replaceChildren(...['',...models].map(value=>{
  const option=el('option',value||'跟随 CLI')
  option.value=value
  return option
 }))
 picker.value=defaultModel||''
 picker.disabled=false
}
picker.onchange=async()=>{
 saving=picker.disabled=true
 const status=$('#modelStatus')
 status.textContent='保存中…'
 try{
  await api('set_default_model',{model:picker.value})
  status.textContent='已保存'
 }catch(e){status.textContent=e.message}
 finally{saving=false;last='';await refresh()}
}
const sortPicker=$('#sort')
const collator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'})
function aliases(a){return [...new Set([...a.agents.map(x=>x.account),a.alias].filter(Boolean))]}
function sorted(rows,mode){
 if(mode==='priority'){
  const rank=a=>Math.min(...a.agents.map(x=>x.dispatchRank??Infinity))
  return [...rows].sort((a,b)=>rank(a)-rank(b)||Number(!!a.current)-Number(!!b.current))
 }
 if(!['recent','oldest','asc','desc'].includes(mode))return rows
 const byTime=mode==='recent'||mode==='oldest'
 const key=a=>byTime?Date.parse(a.loggedInAt):aliases(a)[0]
 const sign=mode==='recent'||mode==='desc'?-1:1
 return [...rows].sort((a,b)=>{
  const x=key(a),y=key(b)
  if(!x||!y)return Number(!!y)-Number(!!x)
  return sign*(byTime?x-y:collator.compare(x,y))
 })
}
let visible=[],context={},selectedWorkspace
let expanded=null
function renderList(){
 const q=($('#search').value||'').trim().toLowerCase()
 const filtered=visible.filter(a=>!q||[...aliases(a),a.email,a.name].some(v=>v?.toLowerCase().includes(q)))
 $('#list').replaceChildren()
 if(selectedWorkspace&&(!q||selectedWorkspace.name.toLowerCase().includes(q))){
  const row=el('article','','entry selection')
  const main=el('div','','tr')
  const head=el('div','','id')
  head.append(el('b','当前选中工作区'),el('span','只读','badge'))
  main.append(head,el('div',selectedWorkspace.name,'where'),el('small','额度未知'),el('small','额度未知'),el('small','身份未核验'))
  row.append(main)
  $('#list').append(row)
 }
 if(!$('#list').children.length&&!filtered.length)$('#list').append(el('div',q?'没有匹配的账号':'暂无账号','empty'))
 for(const a of sorted(filtered,sortPicker.value))$('#list').append(card(a,context))
}
$('#search').oninput=renderList
$('#add').onclick=()=>{
 const form=$('form')
 form.hidden=!form.hidden
 $('#add').setAttribute('aria-expanded',String(!form.hidden))
 if(!form.hidden)$('form input').focus()
}
try{
 const saved=localStorage.getItem('identitySort')||'default'
 sortPicker.value=saved.startsWith('priority-')?'priority':saved
 if(saved!==sortPicker.value)localStorage.setItem('identitySort',sortPicker.value)
}catch{}
sortPicker.onchange=()=>{
 try{localStorage.setItem('identitySort',sortPicker.value)}catch{}
 renderList()
}
function card(a,d){
 const row=el('article','','entry')
 const main=el('div','','tr')
 const head=el('div','','id')
 const label=aliases(a).join(' · ')
 const key=a.ref||label||a.email
 const initial=label||a.email||'？'
 const team=/^team(\d+)$/i.exec(initial)
 const avatar=el('span',team?'T'+team[1].slice(-2):initial[0].toUpperCase(),'avatar t'+(a.current?0:team?Number(team[1])%4:1))
 const info=el('div','')
 info.append(el('b',label||a.email||'邮箱未提供'))
 if(a.current)info.append(el('span','当前','badge'))
 if(label)info.append(el('small',a.email||'邮箱未提供'))
 head.append(avatar,info)
 const space=el('div',a.name||'未提供','where')
 space.append(el('small',a.plan||'套餐未提供'))
 const login=el('div','未知','when')
 if(a.loggedInAt){
  const date=new Date(a.loggedInAt)
  login.textContent=date.toLocaleDateString('zh-CN',{month:'2-digit',day:'2-digit'})
  login.append(el('small',date.toTimeString().slice(0,5)))
  login.title=date.toLocaleString('zh-CN')
 }
 const toggle=el('button','•••','icon')
 toggle.setAttribute('aria-label','管理 '+initial)
 const extra=el('div','','extra')
 function show(open){
  extra.hidden=!open
  toggle.setAttribute('aria-expanded',String(open))
  row.className=open?'entry open':'entry'
 }
 show(!!key&&expanded===key)
 main.onclick=()=>{
  const open=extra.hidden
  expanded=open?key:null
  for(const other of document.querySelectorAll('.entry.open')){
   other.className='entry'
   other.querySelector('.extra').hidden=true
   other.querySelector('.icon').setAttribute('aria-expanded','false')
  }
  show(open)
 }
 main.append(head,space,meter('5 小时',a.fiveHour),meter('每周',a.weekly),login,toggle)
 row.append(main,extra)
 const stale=a.checkedAt&&(Date.now()-Date.parse(a.checkedAt)>90000||[a.fiveHour,a.weekly].some(w=>Date.parse(w?.resetsAt)<=Date.now()))
 const state=stale?'数据已过期':a.authorization==='verified'?(a.weekly&&a.fiveHour?'已更新':'部分额度未提供'):
  a.authorization==='reauth_required'?'授权过期或失效':d.locked?'操作中，暂停查询':'未登录或查询失败'
 const detail=[state,a.checkedAt&&local(a.checkedAt),a.ref&&'编号 '+a.ref,a.credits!=null&&'积分 '+a.credits,a.resetCredits!=null&&'重置次数 '+a.resetCredits]
 if(state!=='已更新')info.append(el('small',state,'warn'))
 if(a.shared)info.append(el('small','授权共享或无法核验','warn'))
 if(a.loggedInAt)detail.push('最近登录 '+login.title)
 extra.append(el('small',detail.filter(Boolean).join(' · '),state==='已更新'?'':'warn'))
 const actions=el('div','','actions')
 function button(text,name,account){
  const b=el('button',text)
  b.disabled=!!(selectedWorkspace&&name==='switch_desktop_account'||d.error||d.locked||d.running||name==='switch_desktop_account'&&(d.currentShared||a.shared||d.canSave&&!d.registered))
  b.onclick=async()=>{
   let alias=a.alias
   if(name==='switch_desktop_account'){
    if(!confirm('请先保存桌面工作并等待任务结束。切换至 '+alias+' 并重启应用？'))return
   }else if(name==='separate_desktop_account'){
    if(!confirm('独立登录并更新此桌面存档，保留代理授权。'+(a.current?'请先保存工作，应用将重启。':'')))return
   }else if(name==='add_agent'){
    account=prompt('输入新代理别名，在浏览器中独立登录同一用户和工作区')
    if(!account)return
   }else{
    alias=prompt('请输入未使用的桌面别名'+(account?'，随后请独立登录同一身份':''),account||'')
    if(!alias)return
   }
   try{await api(name,{account,alias,ref:a.ref});await refresh()}catch(e){alert(e.message)}
  }
  actions.append(b)
 }
 for(const x of a.agents){
  const line=el('div','','agent')
  const badge=x.eligible&&!stale?'可派工':x.authorization==='reauth_required'?'需重新登录':x.status==='pending'?'等待授权':x.status==='signed_out'?'未登录':x.authorization==='verified'?'暂不推荐':'验证失败'
  const first=x.firstLoginAt?new Date(x.firstLoginAt).toLocaleString('zh-CN')+(x.firstLoginEstimated?'（估算）':''):'未知'
  const priority=!stale&&x.dispatchRank?' · 调度优先级 '+x.dispatchRank+(x.desktopCurrent?'（桌面主控，最后选用）':''):''
  line.append(el('span',badge+' · '+x.account,'badge '+(x.eligible?'ok':'warn')),el('small',x.running+' 个任务 · 首次登录 '+first+priority))
  const action={signed_in:'logout',signed_out:'login',pending:'cancel'}[x.status]
  if(action){
   const b=el('button',{logout:'退出代理',login:'登录代理',cancel:'取消登录'}[action])
   b.disabled=!!(d.locked||x.running||pending&&action!=='cancel')
   b.onclick=()=>act(action,x.account)
   line.append(b)
  }
  extra.append(line)
 }
 if(a.current&&!a.registered)button('保存并设置别名','save_current_desktop')
 if(a.unnamed)button('设置别名','alias_desktop_account')
 if(a.alias&&!a.current)button('切换到桌面并重启','switch_desktop_account')
 if(a.registered)button('独立重新登录','separate_desktop_account')
 if(a.current||a.registered){
  if(!a.agents.length)button('添加为代理 · 独立登录','add_agent')
 }else if(a.ref){
  const agent=a.agents.find(x=>x.status==='signed_in')
  if(agent)button('独立导入桌面', 'import_desktop_account',agent.account)
 }
 extra.append(actions)
 return row
}
let pending,seq=0
async function refresh(force=false){
 const current=++seq

 clearTimeout(timer)
 try{
  $('#refresh').disabled=true
  const data=await api(force===true?'refresh':'state')
  if(current!==seq)return
  pending=data.pending
  if(last!==JSON.stringify(data)||data.identities){
   last=JSON.stringify(data)
   renderModels(data)
   if(!dispatchSaving){
    dispatchSwitch.checked=data.autoDispatch===true
    dispatchSwitch.disabled=typeof data.autoDispatch!=='boolean'
   }
   const d=data.desktop||{}
   const identities=data.identities||data.accounts.map(x=>({agents:[x],...x}))
   $('#desktop').textContent=!data.identities?'后台待更新，暂时仅显示代理':d.error||d.result+(d.canSave&&!d.registered?' · 请先保存当前桌面账号再切换':'')
   if($('#desktop').textContent==='待命')$('#desktop').textContent=''
   const active=identities.find(a=>a.current)
   $('#total').textContent=identities.length
   selectedWorkspace=data.selectedWorkspace
   $('#current').textContent=selectedWorkspace?selectedWorkspace.name+'（只读）':active?active.name||aliases(active)[0]||active.email||'未命名':'未识别'
   $('#current').title=$('#current').textContent
   $('#eligible').textContent=data.accounts.filter(a=>a.eligible).length+' / '+data.accounts.length
   $('#status').textContent='自动刷新 · '+new Date().toTimeString().slice(0,5)
   $('#msg').textContent=data.notice
   if(data.authorize){
    const a=document.createElement('a')
    a.href=data.authorize;a.target='_blank';a.rel='noopener noreferrer';a.textContent='打开 OpenAI 授权页'
    const copy=el('button','复制登录链接')
    copy.type='button'
    copy.onclick=async()=>{
     try{
      await navigator.clipboard.writeText(data.authorize)
      copy.textContent='已复制，请粘贴到隐私窗口'
     }catch{
      copy.textContent='请右键复制旁边的链接'
     }
    }
    $('#msg').append(document.createElement('br'),copy,' ',a)
   }
   $('form button').disabled=!!data.pending
   visible=identities
   context=d
   $('#summary').textContent=identities.length+' 个账号 · '+data.accounts.filter(a=>a.eligible).length+' 个代理符合调度条件'
   renderList()
  }
  timer=setTimeout(refresh,data.pending||data.desktop?.locked?1800:60000)
 }catch(e){
  if(current!==seq)return
  for(const id of ['#total','#current','#eligible','#status','#desktop'])$(id).textContent='—'
  selectedWorkspace=null;$('#current').title='';visible=[];last='';$('#list').replaceChildren();$('#summary').textContent='查询失败';$('#msg').textContent=e.message
  timer=setTimeout(refresh,30000)
 }finally{if(current===seq)$('#refresh').disabled=false}
}
$('#refresh').onclick=()=>refresh(true)
async function act(name,account){
 if(name==='logout'&&!confirm('退出 '+account+' 的本地登录？'))return
 try{await api(name,{account});$('form input').value='';last='';await refresh()}
 catch(e){$('#msg').textContent=e.message}
}
$('form').onsubmit=e=>{e.preventDefault();act('login',$('form input').value)}
window.onfocus=refresh
refresh()
