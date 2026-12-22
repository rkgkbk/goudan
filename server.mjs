import {readWorkspace,query,summarize,recommend} from './usage.mjs'
import fs from 'node:fs'
import http from 'node:http'
import {spawn,execFileSync} from 'node:child_process'
import {desktop} from './desktop.mjs'
import {createHash,randomUUID} from 'node:crypto'
import {homedir} from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
process.umask(0o077)
const root=import.meta.dirname, home=homedir()
process.chdir(root)
const cli=home+'/.local/bin/codex', host='127.0.0.1:49381'
const key=fs.readFileSync('key','utf8').trim()
const env={HOME:home,USER:process.env.USER,LANG:'en_US.UTF-8',TMPDIR:process.env.TMPDIR,PATH:home+'/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'}
function check(ok,msg){if(!ok)throw Error(msg)}
function accountDir(a){
 check(typeof a==='string'&&/^[一-鿿a-z0-9][一-鿿a-z0-9_-]{0,31}$/.test(a),'请用汉字、小写字母、数字、短横线或下划线命名，最长 32 位')
 const dir=root+'/accounts/'+a
 if(fs.existsSync(dir))check(fs.lstatSync(dir).isDirectory(),'Invalid account directory')
 return dir
}
function options(a,cwd=root){return {cwd,env:{...env,CODEX_HOME:accountDir(a)}}}
function status(a){
 check(fs.existsSync(accountDir(a)),'账号不存在')
 try{execFileSync(cli,['login','status'],{...options(a),stdio:'ignore',timeout:5000});return 'signed_in'}
 catch(e){return e.status===1?'signed_out':'unknown'}
}
let login=null,notice=''
check(key.length>0,'Invalid key')
const desk=desktop({root,home,env,accountDir,busy:()=>running.size+Number(!!login)+[...usage.values()].filter(x=>x.pending).length})
const usage=new Map()
const label=value=>typeof value==='string'?value.trim().slice(0,200):''
function cached(id,force,load){
 let entry=usage.get(id)
 if(!entry||!entry.pending&&(force||entry.expires<=Date.now())){
  entry={pending:true}
  usage.set(id,entry)
  entry.value=load().catch(()=>summarize({})).then(info=>{
   entry.pending=false
   entry.expires=Math.min(Date.now()+(info.authorization==='verified'?60000:15000),
    ...[info.fiveHour,info.weekly].filter(w=>w?.resetsAt).map(w=>Date.parse(w.resetsAt)))
   return info
  })
 }
 return entry.value
}
async function directoryState(force,all){
 const {groups,unsafe,selected}=desk.inventory()
 desk.firstLogins(groups,login?.account)
 const agents=[],identities=[]
 const reads=new Map()
 function remote(s,limits,profile){
  const id='web/'+createHash('sha256').update(JSON.stringify([s.workspace,s.access,limits,profile])).digest('hex')
  if(!reads.has(id))reads.set(id,cached(id,force,async()=>{
   const data=await readWorkspace(s,limits,profile)
   return {...summarize(data),name:label(data.name)}
  }))
  return reads.get(id)
 }
 await Promise.all([...groups.values()].map(async group=>{
  const {sources,agents:names,...base}=group
  if(!all&&!names.length)return
  const name=label(base.name)||sources.map(s=>label(s.name)).find(Boolean)
  const source=sources.find(s=>s.access)
  const shared=names.some(n=>unsafe.has(n))
  const desktopSource=sources.find(s=>!s.account&&s.access)
  const details=all&&source&&!desk.locked&&!name?remote(source,false,true):null
  const rows=await Promise.all(names.map(async account=>{
   const state=login?.account===account?'pending':status(account)
   const row={account,status:state,desktopCurrent:!!base.current,
    firstLoginAt:state==='pending'?null:base.firstLoginAt??null,
    firstLoginEstimated:state!=='pending'&&!!base.firstLoginEstimated,
    running:[...running.values()].filter(r=>r.task.account===account).length}
   if(state!=='signed_in'||desk.locked)return {...row,authorization:state==='signed_in'?'unknown':state,eligible:false}
   const agent=sources.find(s=>s.account===account)
   const info=unsafe.has(account)
    ?agent?.access?await remote(agent,true,false):summarize({})
    :await cached(account+'/'+base.ref,force,async()=>summarize(await query(cli,options(account))))
   return {...row,...info}
  }))
  agents.push(...rows)
  if(!all)return
  const verified=rows.find(r=>r.authorization==='verified')
  const fallback=!verified&&desktopSource&&!desk.locked
   ?remote(desktopSource,true,false):null
  const [web,limits]=await Promise.all([details,fallback])
  const alternative=!name&&!web?.name&&sources.find(s=>s.access&&s.access!==source?.access)
  const other=alternative&&!desk.locked?await remote(alternative,false,true):null
  const info=verified||limits||rows[0]||summarize({})
  const {checkedAt,authorization,fiveHour,weekly,credits,resetCredits}=info
  const latest=sources.reduce((v,s)=>Math.max(v,s.loginTime||0),0)
  identities.push({...base,loggedInAt:latest?new Date(latest*1000).toISOString():null,shared,checkedAt,authorization,fiveHour,weekly,credits,resetCredits,
   email:sources.map(s=>label(s.email)).find(Boolean)||label(base.email)||null,
   name:name||web?.name||other?.name||null,
   plan:label(info.plan)||sources.map(s=>label(s.plan)).find(Boolean)||label(base.plan)||null,
   agents:names})
 }))
 const accounts=recommend(agents.sort((a,b)=>a.account.localeCompare(b.account)))
 for(const row of identities)row.agents=accounts.filter(a=>row.agents.includes(a.account))
 identities.sort((a,b)=>Number(b.current)-Number(a.current)||a.ref.localeCompare(b.ref))
 for(const [k,v] of usage)if(!v.pending&&v.expires<Date.now())usage.delete(k)
 let selectedWorkspace
 if(all&&selected){
  const short=createHash('sha256').update(selected.workspace).digest('hex').slice(0,8)
  const fallback='工作区 #'+short
  let name
  if(selected.access&&!desk.locked){
   const profile=await remote(selected,false,true)
   name=profile.name
  }
  selectedWorkspace={name:name||fallback,readOnly:true}
 }
 return {accounts,identities,desktop:desk.view(),selectedWorkspace}
}
function modelSettings(){
 const choices=new Set()
 for(const entry of fs.readdirSync('accounts',{withFileTypes:true})){
  if(!entry.isDirectory()||entry.name.startsWith('.'))continue
  try{
   const file=accountDir(entry.name)+'/models_cache.json'
   if(!fs.lstatSync(file).isFile())continue
   const {models}=JSON.parse(fs.readFileSync(file,'utf8'))
   if(!Array.isArray(models))continue
   for(const m of models){
    if(m?.visibility==='list'&&typeof m.slug==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(m.slug))choices.add(m.slug)
   }
  }catch{continue} // Missing or incomplete cache for this account
 }
 let defaultModel=''
 try{
  const saved=JSON.parse(fs.readFileSync('default-model.json','utf8'))
  if(choices.has(saved))defaultModel=saved
 }catch{} // No usable override
 return {models:[...choices].sort(),defaultModel}
}
function autoDispatch(){
 try{return fs.readFileSync('auto-dispatch.json','utf8')==='true'}
 catch{return false}
}
async function manage(name,{account,model,enabled}){
 if(name==='set_auto_dispatch'){
  check(typeof enabled==='boolean','开关必须为布尔值')
  fs.writeFileSync('auto-dispatch.json.tmp',JSON.stringify(enabled))
  fs.renameSync('auto-dispatch.json.tmp','auto-dispatch.json')
  return {autoDispatch:autoDispatch()}
 }
 if(name==='set_default_model'){
  check(model===''||modelSettings().models.includes(model),'请选择当前列表中的模型')
  fs.writeFileSync('default-model.json.tmp',JSON.stringify(model))
  fs.renameSync('default-model.json.tmp','default-model.json')
  return true
 }
 if(name==='state'||name==='refresh')return {...await directoryState(name==='refresh',true),...modelSettings(),autoDispatch:autoDispatch(),notice,pending:login?.account,authorize:login?.url}
 check(!desk.locked,'桌面操作中')
 const dir=accountDir(account)
 if(name==='cancel'){
  check(login?.account===account,'没有待处理的登录')
  login.child.kill();return
 }
 check(!login,'请先完成当前登录')
 check(![...running.values()].some(r=>r.task.account===account),'该账号正在执行任务')
 for(const [k,v] of usage)if(k.startsWith(account+'/')){
  check(!v.pending,'额度查询中')
  usage.delete(k)
 }
 if(name==='logout'){
  check(fs.existsSync(dir),'账号不存在')
  desk.firstLogins(desk.inventory().groups)
  execFileSync(cli,['logout'],{...options(account),stdio:'ignore',timeout:10000})
  notice=account+' 已退出';return
 }
 check(name==='login','Invalid action')
 if(!fs.existsSync(dir)){
  fs.mkdirSync(dir)
  fs.writeFileSync(dir+'/config.toml','cli_auth_credentials_store = "file"\n')
 }
 check(status(account)==='signed_out','请核对登录状态')
 const child=spawn(cli,['login'],{...options(account),stdio:['ignore','pipe','pipe'],timeout:300000})
 login={account,child}
 notice='请复制登录链接到隐私窗口，确认所选 ChatGPT 账号后再授权。'
 for(const stream of [child.stdout,child.stderr]){
  readline.createInterface({input:stream}).on('line',line=>{
   const url=line.match(/https:\/\/auth\.openai\.com\/oauth\/authorize\?[^\s\x1b]+/)?.[0]
   if(url&&login?.child===child)login.url=url
  })
 }
 child.on('error',()=>{})
 child.on('close',code=>{
  login=null
  notice=account+(code===0?' 登录完成':' 登录取消或未成功')
  if(code===0){
   try{desk.firstLogins(desk.inventory().groups,null,account)}
   catch{notice+='，首次登录记录保存失败'}
  }
 })
}
function git(cwd,...args){
 try{return execFileSync('/usr/bin/git',['-C',cwd,...args],{env,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']}).trim()}
 catch(e){throw Error('Git 操作失败，请检查仓库、Mac 文件权限和 HEAD。'+(e.stderr||'').slice(-300))}
}
function directory(p){
 check(typeof p==='string'&&path.isAbsolute(p),'需要绝对路径')
 const cwd=fs.realpathSync(p)
 check(git(cwd,'rev-parse','--is-inside-work-tree')==='true','需要 Git 工作目录')
 return cwd
}
function worktree(repo){
 const cwd=directory(repo), id=randomUUID().slice(0,12)
 const folder=path.basename(git(cwd,'rev-parse','--show-toplevel'))
 const target=home+'/.codex/worktrees/'+id+'/'+folder,branch='codex/agent-'+id
 git(cwd,'worktree','add','-b',branch,target,'HEAD')
 return {cwd:target,branch,base:git(target,'rev-parse','HEAD')}
}
const running=new Map(), tasks=new Map()
function save(t){
 const file='tasks/'+t.id+'.json'
 fs.writeFileSync(file+'.tmp',JSON.stringify(t));fs.renameSync(file+'.tmp',file)
 tasks.set(t.id,t)
}
for(const f of fs.readdirSync('tasks').filter(f=>f.endsWith('.json'))){
 const t=JSON.parse(fs.readFileSync('tasks/'+f))
 if(['running','stopping'].includes(t.status)){t.status='interrupted';save(t)}
 tasks.set(t.id,t)
}
function summary(t){return {id:t.id,account:t.account,cwd:t.cwd,write:t.write,model:t.model,status:t.status,updated:t.updated}}
function validatePrompt(p){check(typeof p==='string'&&p.trim()&&p.length<=60000,'请输入 1 到 60000 字符的任务')}
function start({account,cwd,prompt,write=false},previous){
 check(!desk.locked,'桌面操作中')
 validatePrompt(prompt)
 check(typeof write==='boolean','Invalid write flag')
 check(login?.account!==account&&status(account)==='signed_in','请先在管理页登录此账号')
 cwd=directory(cwd)
 const top=git(cwd,'rev-parse','--show-toplevel')
 for(const r of running.values())check(r.top!==top||(!write&&!r.task.write),'该目录有任务在运行')
 const model=previous?previous.model||'':modelSettings().defaultModel
 const t={id:randomUUID(),account,cwd,write,model,status:'running',updated:new Date().toISOString(),thread:previous?.thread}
 const args=['exec','--json','--sandbox',write?'danger-full-access':'read-only','-c','approval_policy="never"',...(model?['--model',model]:[]),...t.thread?['resume',t.thread]:[],'-']
 const child=spawn(cli,args,{...options(account,cwd),detached:true})
 const r={task:t,child,top}
 running.set(t.id,r);save(t)
 let stderr=''
 child.stderr.on('data',d=>{stderr=(stderr+d).slice(-1500)})
 child.on('error',e=>{stderr=e.message})
 child.stdin.on('error',()=>{});child.stdin.end(prompt)
 readline.createInterface({input:child.stdout}).on('line',line=>{
  let e
  try{e=JSON.parse(line)}catch{return}
  if(e.type==='thread.started'){t.thread=e.thread_id;save(t)}
  t.activity=e.item?.type||e.type
  if(e.item?.type==='agent_message')t.result=e.item.text
  if(e.type==='turn.failed')t.error=e.error?.message||'Turn failed'
  t.updated=new Date().toISOString()
 })
 child.on('close',code=>{
  clearTimeout(r.timer);running.delete(t.id);usage.delete(t.account)
  t.status=t.status==='stopping'?'stopped':code===0&&!t.error?'completed':'failed'
  if(t.status==='failed')t.error||=stderr||'CLI exited '+code
  t.updated=new Date().toISOString();save(t)
  if(r.next&&t.status==='completed'){
   try{t.next=start({...t,prompt:r.next},t).id}catch(e){t.followUpError=e.message}
   save(t)
  }
 })
 return summary(t)
}
function signal(r,sig){try{process.kill(-r.child.pid,sig)}catch(e){if(e.code!=='ESRCH')throw e}}
function rpc(name,a){
 if(name==='list_accounts')return directoryState(true,false).then(d=>d.accounts)
 if(name==='list_identities')return directoryState(true,true)
 if(name==='create_worktree')return worktree(a.repo)
 if(name==='start_task')return start(a)
 if(name==='list_tasks')return [...tasks.values()].sort((x,y)=>y.updated.localeCompare(x.updated)).slice(0,100).map(summary)
 const t=tasks.get(a.id),r=running.get(a.id)
 check(t,'未知任务')
 if(name==='get_result')return t
 if(name==='get_progress')return {...summary(t),activity:t.activity,queued:!!r?.next,next:t.next}
 if(name==='resume_task'){
  check(!r&&t.thread,'没有可恢复的会话')
  check(![...running.values()].some(x=>x.task.thread===t.thread),'此会话已有任务在运行')
  return start({...t,prompt:a.prompt},t)
 }
 check(r&&t.status==='running','任务未运行')
 if(name==='send_message'){
  validatePrompt(a.prompt);check(!r.next,'已有一条待处理消息')
  r.next=a.prompt;return 'Queued for next turn'
 }
 check(name==='stop_task','未知操作')
 t.status='stopping';signal(r,'SIGTERM');r.timer=setTimeout(()=>signal(r,'SIGKILL'),5000)
 return summary(t)
}
process.on('SIGTERM',()=>{for(const r of running.values())signal(r,'SIGTERM');process.exit()})
http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store')
 res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'unsafe-inline'")
 res.setHeader('Referrer-Policy','no-referrer')
 try{
  check(req.headers.host===host,'Invalid host')
  if(req.method==='GET'&&['/','/ui.js'].includes(req.url)){
   res.setHeader('Content-Type',req.url==='/'?'text/html; charset=utf-8':'text/javascript; charset=utf-8')
   return res.end(fs.readFileSync(req.url==='/'?'index.html':'ui.js'))
  }
  check(req.method==='POST'&&req.headers['content-type']==='application/json','Unauthorized')
  check(req.url==='/admin'?req.headers.origin==='http://'+host:req.url==='/rpc'&&!req.headers.origin,'Invalid origin')
  if(req.url==='/rpc')check(req.headers.authorization==='Bearer '+key,'Unauthorized')
  let body='';req.setEncoding('utf8')
  for await(const chunk of req){body+=chunk;check(body.length<300000,'Request too large')}
  let input;try{input=JSON.parse(body)}catch{throw Error('Invalid JSON')}
  const {name,args={}}=input
  res.setHeader('Content-Type','application/json')
  if(name==='list_desktop_accounts')return res.end(JSON.stringify(desk.view()))
  const operation=new Map([['switch_desktop_account','switch'],['import_desktop_account','import'],['save_current_desktop','save'],['alias_desktop_account','alias'],['separate_desktop_account','separate']]).get(name)
  if(req.url==='/admin'&&name==='add_agent'){
   desk.begin(undefined,args.account,'agent',args.ref).catch(()=>{})
   return res.end('true')
  }
  if(operation){
   if(name==='import_desktop_account')check(typeof args.account==='string','请指定代理')
   desk.begin(args.alias,operation==='import'?args.account:undefined,operation,args.ref).catch(()=>{})
   return res.end(JSON.stringify({accepted:true,status:'请用 list_desktop_accounts 查看最终结果'}))
  }
  res.end(JSON.stringify(await (req.url==='/rpc'?rpc(name,args):manage(name,args))??true))
 }catch(e){res.writeHead(400,{'Content-Type':'text/plain; charset=utf-8'});res.end(e.message)}
}).listen(49381,'127.0.0.1')
