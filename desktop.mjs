import fs from 'node:fs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {setTimeout as sleep} from 'node:timers/promises'
import {randomUUID,createHash} from 'node:crypto'
const run=promisify(execFile)
const requireOK=x=>{if(!x)throw Error('invalid')}
function read(p,dir=false){
 const s=fs.lstatSync(p,{throwIfNoEntry:false})
 if(!s)return null
 requireOK(dir?s.isDirectory():s.isFile()&&s.nlink===1&&s.size<8e6)
 return dir?true:fs.readFileSync(p,'utf8')
}
function identity(raw){
 if(!raw)return {}
 const {tokens:t}=JSON.parse(raw)
 if(!t?.id_token)return {refresh:t?.refresh_token}
 const claims=JSON.parse(Buffer.from(t.id_token.split('.')[1],'base64url'))
 const a=claims['https://api.openai.com/auth'],u=a?.chatgpt_user_id||a?.user_id
 const workspace=t.account_id||a?.chatgpt_account_id
 requireOK(u&&workspace&&(!a.chatgpt_account_id||a.chatgpt_account_id===workspace)&&t.refresh_token)
 requireOK([u,workspace].every(x=>typeof x==='string'&&!x.includes('::')))
 return {key:u+'::'+workspace,refresh:t.refresh_token,access:t.access_token,workspace,
  loginTime:Number.isSafeInteger(claims.auth_time)&&claims.auth_time>0&&claims.auth_time<=Date.now()/1000+300?claims.auth_time:0,
  email:claims.email,plan:a.chatgpt_plan_type,name:a.chatgpt_account_name}
}
const ref=k=>createHash('sha256').update(k).digest('hex').slice(0,16)
const registry='accounts/registry.json',auth='auth.json'
const file=k=>'accounts/'+Buffer.from(k).toString('base64url')+'.auth.json'
function session(raw){
 try{return identity(raw)}catch{
  try{return {refresh:JSON.parse(raw)?.tokens?.refresh_token}}catch{return {}}
 }
}
// Display only. Never derive an identity key from conflicting claims.
function selection(raw){
 try{
  const {tokens:t}=JSON.parse(raw)
  const claims=JSON.parse(Buffer.from(t.id_token.split('.')[1],'base64url'))
  const old=claims['https://api.openai.com/auth']?.chatgpt_account_id
  const workspace=t.account_id
  if(typeof old==='string'&&old&&old!==workspace&&typeof workspace==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(workspace))
   return {workspace,access:typeof t.access_token==='string'?t.access_token:undefined}
 }catch{}
}
function snapshot(dir){
 read(dir,true);read(dir+'/accounts',true)
 const files={[registry]:read(dir+'/'+registry),[auth]:read(dir+'/'+auth)}
 const db=JSON.parse(files[registry]??'{"schema_version":4,"accounts":[]}')
 requireOK(db.schema_version===4&&Array.isArray(db.accounts))
 for(const a of db.accounts){
  const f=file(a.account_key)
  requireOK(!(f in files))
  files[f]=read(dir+'/'+f)
 }
 return {files,rows:db.accounts,active:db.active_account_key??null,current:session(files[auth]).key}
}
function put(path,data){
 if(data===null)return fs.unlinkSync(path)
 const tmp=path+'.'+randomUUID()
 try{fs.writeFileSync(tmp,data,{mode:0o600,flag:'wx',flush:true});fs.renameSync(tmp,path)}
 finally{fs.rmSync(tmp,{force:true})}
}
const valid=a=>typeof a==='string'&&/^[a-zA-Z0-9一-鿿][a-zA-Z0-9一-鿿_-]{0,63}$/.test(a)&&!/^\d+$/.test(a)
export function mac(env){
 const osa=async code=>(await run('/usr/bin/osascript',['-l','JavaScript','-e',
  'ObjC.import("AppKit");const apps=$.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.openai.codex");'+code],{env,timeout:4000})).stdout.trim()
 async function state(){
  const s=await osa('apps.count===0?"off":apps.count===1&&apps.firstObject.finishedLaunching?"on":"busy"')
  requireOK(['off','on','busy'].includes(s));return s
 }
 async function wait(want){
  let hits=0
  for(let i=0;i<40;i++){
   await sleep(500)
   hits=await state()===want?hits+1:0
   if(hits===3)return
  }
  throw Error('timeout')
 }
 return {state,async quit(){
  requireOK(await osa('apps.count===1&&apps.firstObject.terminate?"yes":"no"')==='yes')
  await wait('off')
 },async open(){
  await run('/usr/bin/open',['-b','com.openai.codex'],{env,timeout:6000})
  await wait('on')
 }}
}
export function desktop({home,root,env,accountDir,busy,app=mac(env),binary='/opt/homebrew/bin/codex-auth'}){
 const dir=home+'/.codex'
 let lock=false,result='待命'
 function agents(){
  return fs.readdirSync(root+'/accounts').filter(a=>!a.startsWith('.')).map(account=>({account,...session(read(accountDir(account)+'/auth.json'))}))
 }
 function inspect(){
  const s=snapshot(dir),list=agents()
  const shared=new Set(),unsafe=new Set()
  for(const [key,raw] of [[s.current,s.files[auth]],...s.rows.map(a=>[a.account_key,s.files[file(a.account_key)]])]){
   const token=session(raw).refresh
   for(const x of list)if(token&&token===x.refresh){shared.add(key);unsafe.add(x.account)}
  }
  return {s,list,shared,unsafe:[...unsafe]}
 }
 // This structure contains credentials and must stay inside the service.
 // Claim each historical directory once. A replacement identity cannot inherit its age.
 function firstLogins(groups,pending,completed){
  const file=root+'/first-logins.json'
  const history=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{records:{},claimed:[]}
  const claimed=new Set(history.claimed)
  let changed=false
  for(const group of groups.values()){
   const names=group.sources.filter(s=>s.account&&s.account!==pending).map(s=>s.account)
   if(!names.length)continue
   const fresh=names.filter(n=>!claimed.has(n))
   if(fresh.length)changed=true
   for(const n of fresh)claimed.add(n)
   if(!history.records[group.ref]){
    const births=fresh.filter(n=>n!==completed).map(n=>fs.statSync(accountDir(n)).birthtime.getTime())
     .filter(t=>t>0&&t<=Date.now())
    history.records[group.ref]={
     firstLoginAt:new Date(births.length?Math.min(...births):Date.now()).toISOString(),
     firstLoginEstimated:!!births.length||!names.includes(completed)
    }
    changed=true
   }
   Object.assign(group,history.records[group.ref])
  }
  if(changed){
   history.claimed=[...claimed]
   fs.writeFileSync(file+'.tmp',JSON.stringify(history),{mode:0o600})
   fs.renameSync(file+'.tmp',file)
  }
 }
 function inventory(){
  const list=agents()
  let s
  try{s=snapshot(dir)}catch{
   s={rows:[],files:{},invalid:true}
   try{
    read(dir,true)
    s.files[auth]=read(dir+'/'+auth)
    s.current=session(s.files[auth]).key
   }catch{}
  }
  const groups=new Map()
  function add(key,source,row){
   const group=groups.get(key)??{ref:ref(key),current:key===s.current,registered:false,agents:[],sources:[]}
   groups.set(key,group)
   if(row)Object.assign(group,{registered:true,alias:valid(row.alias)?row.alias:null,unnamed:!row.alias,
    name:row.account_name,email:row.email,plan:row.plan_type})
   if(source.key===key)group.sources.push(source)
   if(source.account)group.agents.push(source.account)
  }
  if(s.current)add(s.current,session(s.files[auth]))
  for(const row of s.rows)add(row.account_key,session(s.files[file(row.account_key)]),row)
  for(const x of list)add(x.key||'unresolved/'+x.account,x)
  const unsafe=new Set()
  const tokens=[session(s.files[auth]),...s.rows.map(r=>session(s.files[file(r.account_key)])),...list]
  for(const x of list)if(s.invalid||!x.key&&x.refresh||x.refresh&&tokens.some(y=>y!==x&&y.refresh===x.refresh))unsafe.add(x.account)
  return {groups,unsafe,selected:!s.current&&s.files[auth]?selection(s.files[auth]):undefined}
 }
 function view(){
  try{
   const {s,list,unsafe,shared}=inspect()
   const current=s.rows.find(a=>a.account_key===s.current)
   return {result,locked:lock,running:busy(),unsafe,registered:!!current,canSave:!!s.current&&!current?.alias,
    currentShared:shared.has(s.current),
    agents:list.map(x=>{
     const row=s.rows.find(a=>a.account_key===x.key)
     return {account:x.account,linked:!!row,alias:row?.alias||null,current:!!x.key&&x.key===s.current}
    }),
    current:current?current.alias||'已登记未命名':s.current?'未登记':'未知',
    accounts:s.rows.map(a=>({ref:ref(a.account_key),alias:valid(a.alias)?a.alias:null,unnamed:!a.alias,
     current:a.account_key===s.current,shared:shared.has(a.account_key),
     agents:list.filter(x=>x.key===a.account_key).map(x=>x.account)}))}
  }catch{return {result,locked:lock,running:busy(),error:'无法安全读取本机身份或注册表',accounts:[]}}
 }
 async function change(alias,account,mode,id){
  let stage,wasOn=false,attempted=false,backup,phase='检查身份',changed=[],success=false,restart=false
  try{
   const initial=inspect(),{rows,current}=initial.s
   const switching=mode==='switch',separate=mode==='separate'
   const adding=mode==='agent'
   const key=adding?[...new Set([current,...rows.map(r=>r.account_key)])].find(k=>k&&ref(k)===id):mode==='save'?current:mode==='import'?initial.list.find(a=>a.account===account)?.key:
    rows.find(a=>switching?a.alias===alias:ref(a.account_key)===id)?.account_key
   requireOK(key&&(!id||ref(key)===id))
   const existing=rows.find(a=>a.account_key===key)
   const naming=mode==='alias'||mode==='save'&&existing
   restart=switching||separate&&key===current
   if(naming)requireOK(existing&&!existing.alias)
   if(!adding&&!switching&&!separate&&!naming)requireOK(!existing)
   if(switching)requireOK(!initial.shared.has(key)&&!initial.shared.has(current))
   stage=fs.mkdtempSync(root+'/.desktop-')
   fs.chmodSync(stage,0o700)
   const work=stage+'/home/.codex'
   fs.mkdirSync(work+'/accounts',{recursive:true})
   const opts={cwd:stage,env:{...env,HOME:stage+'/home',CODEX_HOME:work},timeout:15000}
   const cli=async(...args)=>(await run(binary,args,opts)).stdout.trim()
   requireOK(await cli('--version')==='codex-auth 0.4.1')
   if(adding||mode==='import'||separate){
    phase=result='等待独立浏览器登录，请核对用户和工作区'
    fs.mkdirSync(stage+'/login')
    fs.writeFileSync(stage+'/login/config.toml','cli_auth_credentials_store = "file"\n')
    await run(home+'/.local/bin/codex',['login'],{...opts,env:{...opts.env,HOME:home,CODEX_HOME:stage+'/login'},timeout:300000})
    const fresh=identity(read(stage+'/login/auth.json'))
    requireOK(fresh.key===key&&!agents().some(x=>x.refresh===fresh.refresh))
    requireOK(!Object.values(initial.s.files).some(raw=>session(raw).refresh===fresh.refresh))
   }
   if(adding){
    phase=result='核验独立代理'
    const latest=inspect(),fresh=identity(read(stage+'/login/auth.json'))
    requireOK(!busy()&&fresh.key===key&&JSON.stringify(latest.s.files)===JSON.stringify(initial.s.files))
    requireOK(!latest.list.some(x=>x.refresh===fresh.refresh||x.account===account))
    const dest=accountDir(account)
    requireOK(!Object.values(latest.s.files).some(raw=>session(raw).refresh===fresh.refresh))
    fs.mkdirSync(dest,{mode:0o700})
    try{
     fs.writeFileSync(dest+'/config.toml','cli_auth_credentials_store = "file"\n',{flag:'wx',mode:0o600})
     fs.copyFileSync(stage+'/login/auth.json',dest+'/auth.json',fs.constants.COPYFILE_EXCL)
    }catch(e){
     if(!fs.existsSync(dest+'/auth.json')){
      fs.rmSync(dest+'/config.toml',{force:true})
      fs.rmdirSync(dest)
     }
     throw e
    }
    firstLogins(inventory().groups,null,account)
    result='独立代理已添加 '+account
    return true
   }
   if(restart){
    requireOK(identity(initial.s.files[file(key)]).key===key)
    requireOK(!initial.s.files[auth]||rows.some(a=>a.account_key===current))
    const config=read(dir+'/config.toml')||''
    requireOK(!/^\s*cli_auth_credentials_store\s*=\s*["'](keyring|auto|ephemeral)["']/m.test(config))
    phase=result='等待桌面正常退出'
    const state=await app.state()
    requireOK(state!=='busy')
    wasOn=state==='on'
    if(wasOn)await app.quit()
   }
   phase=result='检查并备份'
   const {s,shared,list}=inspect()
   requireOK(!busy()&&s.files[registry]===initial.s.files[registry]&&s.current===current)
   if(mode==='save')requireOK(s.files[auth]===initial.s.files[auth])
   if(account)requireOK(list.some(x=>x.account===account&&x.key===key))
   if(switching)requireOK(!shared.has(current)&&!shared.has(key))
   if(separate)requireOK(s.files[file(key)]===initial.s.files[file(key)]&&(!restart||s.files[auth]===initial.s.files[auth]))
   for(const [f,v] of Object.entries(s.files))if(v!==null&&(f!==auth||switching))put(work+'/'+f,v)
   phase=result='隔离执行并验证身份'
   if(naming){
    // Schema 4 stores an unset alias as "". Never select by email or display order.
    const db=JSON.parse(s.files[registry])
    db.accounts.find(a=>a.account_key===key).alias=alias
    put(work+'/'+registry,JSON.stringify(db,null,2))
   }else if(separate){
    put(work+'/'+file(key),read(stage+'/login/auth.json'))
    if(restart)put(work+'/'+auth,read(stage+'/login/auth.json'))
   }else if(switching){
    const out=JSON.parse(await cli('switch',alias,'--json'))
    requireOK(out.switched_to?.account_key===key&&out.switched_to.alias===alias)
   }else{
    const source=mode==='save'?stage+'/current.json':stage+'/login/auth.json'
    if(mode==='save')put(source,s.files[auth])
    await cli('import',source,'--alias',alias)
   }
   const next=snapshot(work)
   if(!restart)next.files[auth]=s.files[auth]
   requireOK(next.rows.some(a=>a.account_key===key&&(separate||a.alias===alias)))
   requireOK(identity(next.files[file(key)]).key===key)
   if(separate&&restart)requireOK(next.current===key)
   if(switching)requireOK(next.current===key&&next.active===key)
   else{
    requireOK(next.rows.length===s.rows.length+(existing?0:1)&&next.active===s.active)
    for(const a of s.rows)if(!separate||a.account_key!==key)requireOK(next.files[file(a.account_key)]===s.files[file(a.account_key)])
   }
   requireOK(s.rows.every(a=>next.rows.some(b=>b.account_key===a.account_key&&b.alias===(naming&&a.account_key===key?alias:a.alias))))
   if(restart)requireOK(await app.state()==='off')
   const latest=inspect()
   if(switching)requireOK(!latest.shared.has(current)&&!latest.shared.has(key))
   if(separate||mode==='import')requireOK(!latest.list.some(a=>a.refresh&&a.refresh===identity(next.files[file(key)]).refresh))
   requireOK(JSON.stringify(latest.s.files)===JSON.stringify(s.files)&&!busy())
   backup=fs.mkdtempSync(root+'/.backup-')
   fs.chmodSync(backup,0o700)
   fs.mkdirSync(backup+'/accounts')
   fs.mkdirSync(dir+'/accounts',{recursive:true,mode:0o700})
   const diff=Object.keys(next.files).filter(f=>next.files[f]!==s.files[f]).sort((a,b)=>Number(a===registry)-Number(b===registry))
   for(const f of diff){
    const old=s.files[f]??null
    requireOK(read(dir+'/'+f)===old&&next.files[f]!==null)
    if(old!==null)put(backup+'/'+f,old)
    if(f!==registry)requireOK(identity(next.files[f]).key===(f===auth?key:next.rows.find(a=>file(a.account_key)===f)?.account_key))
   }
   put(backup+'/manifest.json',JSON.stringify(diff))
   for(const f of diff){
    const old=s.files[f]??null
    requireOK(read(dir+'/'+f)===old)
    put(dir+'/'+f,next.files[f]);changed.push([f,old,next.files[f]])
   }
   requireOK(JSON.stringify(snapshot(dir).files)===JSON.stringify(next.files))
   if(restart){
    phase=result='等待官方应用重新打开'
    attempted=true
    await app.open()
    requireOK(snapshot(dir).current===key)
   }
   success=true
   result=separate?'已独立重新登录，代理保持原登录':naming?'已补别名，原授权未修改':mode==='save'?'已保存当前桌面身份':account?'独立登录已导入并关联':'应用已打开，本地身份已核对'
  }catch{
   result=phase+'失败'
   try{
    if(changed.length){
     if(attempted&&await app.state()!=='off')await app.quit()
     if(restart)requireOK(await app.state()==='off')
     requireOK(changed.every(([f,,v])=>read(dir+'/'+f)===v))
     for(const [f,old] of changed.reverse())put(dir+'/'+f,old)
     result+='，已回滚'
    }
    if(wasOn&&await app.state()==='off')await app.open()
   }catch{result+='，请检查应用及私有备份，未强制覆盖'}
  }finally{
   try{if(stage)fs.rmSync(stage,{recursive:true,force:true})}catch{result+='，临时目录需清理'}
   lock=false
  }
  return success
 }
 function begin(alias,account,mode=account===undefined?'switch':'import',id){
  if(lock||busy())throw Error('存在运行任务、登录或切换，请等待完成')
  const v=view()
  if(v.error)throw Error(v.error)
  if(mode==='agent'){
   if(fs.existsSync(accountDir(account))||![...inventory().groups.values()].some(g=>g.ref===id&&(g.current||g.registered)))throw Error('代理名已使用或身份已变化')
   lock=true
   return change(undefined,account,mode,id)
  }
  if(mode!=='separate'&&!valid(alias))throw Error('请指定完整非数字别名')
  if(mode==='switch'){
   const matches=v.accounts.filter(a=>a.alias===alias)
   if(matches.length!==1||matches[0].current)throw Error('请选择唯一且非当前的完整别名')
   if(v.currentShared||matches[0].shared)throw Error('当前或目标身份共享授权，请先独立重新登录')
  }else{
   if(mode!=='separate'&&snapshot(dir).rows.some(a=>a.alias?.toLowerCase()===alias.toLowerCase()))throw Error('别名已存在')
   if(mode==='import'){
    if(typeof account!=='string'||!v.agents.some(a=>a.account===account&&!a.linked))throw Error('未知代理或已关联')
   }else if(mode==='save'){
    if(!v.canSave)throw Error('当前身份未知或已有别名，不覆盖')
   }else if(mode==='alias'||mode==='separate'){
    const matches=v.accounts.filter(a=>a.ref===id)
    if(matches.length!==1||mode==='alias'&&!matches[0].unnamed)throw Error('请检查存档编号或已有别名')
   }else throw Error('未知操作')
  }
  lock=true;result='正在检查桌面身份'
  return change(alias,account,mode,id)
 }
 return {inventory,firstLogins,view,begin,get locked(){return lock}}
}
