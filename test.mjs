import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
process.chdir(import.meta.dirname)
const cwd=fs.mkdtempSync(tmpdir()+'/manager-test-'),repo=cwd+'/repo'
const port=50000+Math.floor(Math.random()*12000),url='http://127.0.0.1:'+port
const key=randomUUID()
for(const name of ['accounts','tasks','.local/bin','repo'])fs.mkdirSync(cwd+'/'+name,{recursive:true})
for(const file of ['server.mjs','mcp.mjs','usage.mjs','desktop.mjs'])fs.writeFileSync(cwd+'/'+file,fs.readFileSync(file,'utf8').replaceAll('49381',String(port)))
fs.writeFileSync(cwd+'/key',key)
fs.writeFileSync(cwd+'/.local/bin/codex',`#!/bin/sh
cd "$CODEX_HOME" || exit 3
case "$1" in
 login) if [ "$2" = status ]; then test -f fake; else touch fake; if test -f fixture; then cp fixture auth.json; fi; fi;;
 logout) rm -f fake auth.json;;
 app-server)
 read -r init
 echo '{"id":1,"result":{}}'
 read -r ready
 read -r req
 echo '{"id":2,"result":{"rateLimits":{"primary":{"windowDurationMins":300,"usedPercent":96},"secondary":{"windowDurationMins":10080,"usedPercent":62}}}}'
 ;;
 exec)
 echo '{"type":"thread.started","thread_id":"abc"}'
 echo "$4" > sandbox
 echo "$@" >> launches
 read -r prompt
 if [ "$prompt" = slow ]; then sleep 20; else sleep 0.3; fi
 echo '{"type":"item.completed","item":{"type":"agent_message","text":"'$(basename "$CODEX_HOME")'"}}'
 ;;
esac`,{mode:0o700})
const git=(...a)=>execFileSync('/usr/bin/git',['-C',repo,...a],{env:{HOME:cwd,PATH:'/usr/bin:/bin'},stdio:'ignore'})
git('init');git('-c','user.name=test','-c','user.email=test@example.invalid','commit','--allow-empty','-m','test')
fs.writeFileSync(cwd+'/http-fixture.mjs',`
import fs from 'node:fs'
globalThis.fetch=async(url,opts)=>{
 if(opts.redirect!=='error'||opts.headers['ChatGPT-Account-Id']!=='other')throw Error()
 fs.appendFileSync('reads',url+'\\n')
 await new Promise(resolve=>setTimeout(resolve,80))
 return Response.json(url.endsWith('/usage')?{account_id:'other',plan_type:'plus',rate_limit:{
  primary_window:{limit_window_seconds:18000,used_percent:35,reset_at:2200000000},
  secondary_window:{limit_window_seconds:604800,used_percent:12}
 }}:{accounts:{other:{account:{name:'Studio'}},org:{account:{name:'Wrong'}}}})
}`)
const daemon=spawn(process.execPath,['--import','./http-fixture.mjs','server.mjs'],{cwd,env:{HOME:cwd,USER:'test'},stdio:'inherit'})
async function call(name,args={},admin=false){
 const res=await fetch(url+(admin?'/admin':'/rpc'),{method:'POST',headers:{'content-type':'application/json',...(admin?{origin:url}:{authorization:'Bearer '+key})},body:JSON.stringify({name,args})})
 if(!res.ok)throw Error(await res.text())
 return res.json()
}
async function until(fn){for(let n=0;n<100;n++){if(await fn())return;await sleep(50)}throw Error('timeout')}
try{
 await until(()=>call('list_accounts').catch(()=>false))
 assert.ok(await call('state',{},true))
 assert.equal((await fetch(url+'/rpc',{method:'POST'})).ok,false)
 for(const [route,headers] of [['/admin',{}],['/admin',{origin:'null'}],['/admin',{origin:'https://example.org'}],['/rpc',{}]]){
  const res=await fetch(url+route,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({name:route==='/admin'?'state':'list_accounts'})})
  assert.equal(res.status,400)
 }
 await assert.rejects(call('login',{account:'../bad'},true))
 const archives=cwd+'/.codex/accounts'
 fs.mkdirSync(archives,{recursive:true})
 const registry=archives+'/registry.json'
 fs.writeFileSync(registry,'broken')
 assert.ok((await call('list_desktop_accounts')).error)
 for(const account of ['one','team1']){
  await call('login',{account},true)
  await until(async()=>!(await call('state',{},true)).pending)
 }
 const token='x.'+Buffer.from(JSON.stringify({email:'same@example.invalid','https://api.openai.com/auth':{user_id:'member',chatgpt_account_id:'org'}})).toString('base64url')+'.x'
 const shared=JSON.stringify({tokens:{id_token:token,refresh_token:'fake-shared'}})
 fs.writeFileSync(cwd+'/accounts/team1/auth.json',shared)
 fs.writeFileSync(archives+'/'+Buffer.from('member::org').toString('base64url')+'.auth.json',shared)
 fs.writeFileSync(registry,JSON.stringify({schema_version:4,accounts:[{account_key:'member::org',alias:''}]}))
 const desktop=await call('list_desktop_accounts')
 assert.deepEqual(desktop.unsafe,['team1'])
 assert.equal(desktop.agents.find(a=>a.account==='team1').linked,true)
 const mcp=JSON.parse(execFileSync(process.execPath,['mcp.mjs'],{cwd,input:'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_accounts"}}\n'}))
 const accounts=JSON.parse(mcp.result.content[0].text)
 assert.equal(accounts.length,2)
 assert.equal(accounts[0].fiveHour.remainingPercent,4)
 assert.equal(accounts[0].weekly.remainingPercent,38)
 assert.equal(accounts[0].eligible,true)
 assert.equal(accounts[0].firstLoginAt,null)
 assert.ok(accounts.every(a=>!a.recommended&&!a.recommendedFor.length))
 assert.equal(accounts[1].firstLoginEstimated,true)
 assert.equal(accounts[1].firstLoginAt,fs.statSync(cwd+'/accounts/team1').birthtime.toISOString())
 fs.writeFileSync(cwd+'/.codex/auth.json',shared)
 assert.equal((await call('list_accounts')).find(a=>a.account==='team1').desktopCurrent,true)
 const switched=account_id=>fs.writeFileSync(cwd+'/.codex/auth.json',JSON.stringify({tokens:{
  account_id,id_token:token,access_token:'selected-access',refresh_token:'selected-refresh'}}))
 switched('other')
 const selected=await call('list_identities')
 assert.deepEqual(selected.selectedWorkspace,{name:'Studio',readOnly:true})
 assert.ok(selected.identities.every(i=>!i.current))
 assert.ok(selected.accounts.every(a=>!a.desktopCurrent))
 assert.equal(selected.desktop.canSave,false)
 assert.doesNotMatch(JSON.stringify(selected),/selected-access|selected-refresh|id_token|refresh_token/)
 assert.equal(JSON.stringify(selected).includes(token),false)
 assert.match(fs.readFileSync(cwd+'/reads','utf8').trim(),/^https:\/\/chatgpt\.com\/backend-api\/accounts\/check\/[^\s]+$/)
 fs.unlinkSync(cwd+'/reads')
 switched('offline-private')
 const offline=await call('state',{},true)
 assert.match(offline.selectedWorkspace.name,/^工作区 #[a-f0-9]{8}$/)
 assert.doesNotMatch(JSON.stringify(offline),/offline-private|Studio|selected-access|selected-refresh/)
 const fakeCurrent='x.'+Buffer.from(JSON.stringify({email:'same@example.invalid','https://api.openai.com/auth':{user_id:'member',chatgpt_account_id:'other'}})).toString('base64url')+'.x'
 fs.writeFileSync(cwd+'/.codex/auth.json',JSON.stringify({tokens:{id_token:fakeCurrent,access_token:'mock-access',refresh_token:'only-current'}}))
 const [state]=await Promise.all([call('list_identities'),call('refresh',{},true)])
 assert.equal(fs.readFileSync(cwd+'/reads','utf8').trim().split('\n').length,2)
 assert.equal(state.selectedWorkspace,undefined)
 assert.equal(state.identities[0].name,'Studio')
 assert.equal(state.identities[0].fiveHour.remainingPercent,65)
 assert.equal(state.identities[0].weekly.remainingPercent,88)
 assert.equal(state.identities[0].fiveHour.resetsAt,new Date(2200000000000).toISOString())
 assert.equal(state.identities.find(i=>i.registered).name,null)
 assert.ok(state.accounts.every(a=>a.desktopCurrent===false))
 assert.equal(state.identities.length,3)
 assert.equal(state.identities.filter(i=>i.current).length,1)
 assert.equal(state.identities[0].email,'same@example.invalid')
 assert.equal(state.identities[0].agents.length,0)
 assert.equal(state.identities.find(i=>i.registered).agents[0].account,'team1')
 assert.doesNotMatch(JSON.stringify(state),/mock-access|fake-shared|only-current|id_token|refresh_token/)
 const unified=JSON.parse(execFileSync(process.execPath,['mcp.mjs'],{cwd,input:'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_identities"}}\n'}))
 assert.deepEqual(JSON.parse(unified.result.content[0].text).identities.map(i=>i.ref),state.identities.map(i=>i.ref))
 const args={account:'one',cwd:repo,write:true,prompt:'ok'}
 const other=(await call('create_worktree',{repo})).cwd
 const cache=name=>cwd+'/accounts/'+name+'/models_cache.json'
 const listed=slug=>({slug,visibility:'list'})
 fs.writeFileSync(cache('one'),JSON.stringify({models:[listed('x'),listed('--bad'),null,{slug:'hidden',visibility:'hide'}]}))
 fs.writeFileSync(cache('team1'),'broken')
 const settings=()=>call('state',{},true)
 assert.equal((await settings()).autoDispatch,false)
 await assert.rejects(call('set_auto_dispatch',{enabled:'false'},true))
 for(const enabled of [true,false]){
  await call('set_auto_dispatch',{enabled},true)
  assert.equal(fs.readFileSync(cwd+'/auto-dispatch.json','utf8'),String(enabled))
  assert.equal((await settings()).autoDispatch,enabled)
 }
 const select=model=>call('set_default_model',{model},true)
 assert.deepEqual((await settings()).models,['x'])
 fs.writeFileSync(cache('team1'),JSON.stringify({models:[listed('y'),listed('x')]}))
 assert.deepEqual((await settings()).models,['x','y'])
 await select('x')
 for(const invalid of ['hidden','--bad','unknown',null,42])await assert.rejects(select(invalid))
 assert.equal((await settings()).defaultModel,'x')
 const request={jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'start_task',arguments:args}}
 const reply=JSON.parse(execFileSync(process.execPath,['mcp.mjs'],{cwd,input:JSON.stringify(request)+'\n'}))
 const a=JSON.parse(reply.result.content[0].text)
 assert.equal(a.model,'x')
 await select('y')
 await assert.rejects(call('switch_desktop_account',{alias:'one'}),/运行任务/)
 const b=await call('start_task',{account:'team1',cwd:other,prompt:'slow'})
 assert.equal(b.model,'y')
 await call('send_message',{id:a.id,prompt:'more'})
 await call('stop_task',{id:b.id})
 const result=id=>call('get_result',{id})
 await until(async()=>(await result(b.id)).status==='stopped')
 await until(async()=>(await result(a.id)).next)
 const t=await result(a.id)
 assert.equal(t.result,'one')
 await until(async()=>(await result(t.next)).status==='completed')
 fs.writeFileSync(registry,'broken')
 assert.equal((await call('list_accounts')).length,2)
 const c=await call('resume_task',{id:t.next,prompt:'resume'})
 await until(async()=>(await result(c.id)).status==='completed')
 const launches=name=>fs.readFileSync(cwd+'/accounts/'+name+'/launches','utf8').trim().split('\n')
 assert.equal(launches('one').length,3)
 for(const line of launches('one'))assert.match(line,/--model x /)
 await select('')
 assert.equal(JSON.parse(fs.readFileSync(cwd+'/default-model.json')),'')
 const mode=name=>fs.readFileSync(cwd+'/accounts/'+name+'/sandbox','utf8').trim()
 assert.equal(mode('one'),'danger-full-access')
 for(const write of [false,true]){
  const d=await call('start_task',{account:'team1',cwd:repo,write,prompt:'ok'})
  await until(async()=>(await result(d.id)).status==='completed')
  assert.doesNotMatch(launches('team1').at(-1),/--model/)
  assert.equal(mode('team1'),write?'danger-full-access':'read-only')
 }
 const original=await call('start_task',args)
 await until(async()=>(await result(original.id)).status==='completed')
 await select('y')
 const resumed=await call('resume_task',{id:original.id,prompt:'again'})
 await until(async()=>(await result(resumed.id)).status==='completed')
 assert.doesNotMatch(launches('one').at(-1),/--model/)
 fs.writeFileSync(cache('team1'),'broken')
 assert.equal((await settings()).defaultModel,'')
 await assert.rejects(select('y'))
 console.log('OK: dynamic models, validation, MCP launch, queued and resumed models, CLI reset')
 await call('logout',{account:'one'},true)
 assert.deepEqual((await call('list_accounts')).map(a=>a.status),['signed_out','signed_in'])
 const fixture=cwd+'/accounts/one/fixture'
 const signin=async id_token=>{
  fs.writeFileSync(fixture,JSON.stringify({tokens:{id_token,refresh_token:randomUUID()}}))
  await call('login',{account:'one'},true)
  await until(async()=>!(await call('state',{},true)).pending)
  return (await call('list_accounts'))[0]
 }
 const first=await signin(fakeCurrent)
 assert.ok(Date.parse(first.firstLoginAt))
 assert.equal(first.firstLoginEstimated,false)
 await call('logout',{account:'one'},true)
 assert.equal((await signin(token)).firstLoginAt,accounts[1].firstLoginAt)
 await call('logout',{account:'one'},true)
 assert.equal((await signin(fakeCurrent)).firstLoginAt,first.firstLoginAt)
 assert.equal(Object.keys(JSON.parse(fs.readFileSync(cwd+'/first-logins.json')).records).length,2)
 console.log('OK: estimated history, identity changes and persistent re-login')
 console.log('OK: auth isolation, MCP, worktree, concurrent tasks, follow-up, stop, resume, logout')
}finally{daemon.kill();if(daemon.exitCode===null&&daemon.signalCode===null)await once(daemon,'exit');fs.rmSync(cwd,{recursive:true,force:true})}

import {summarize,recommend} from './usage.mjs'
const limits={primary:{windowDurationMins:10080,usedPercent:20},secondary:{windowDurationMins:300,usedPercent:10}}
const good=summarize({rateLimits:limits})
assert.equal(good.fiveHour.remainingPercent,90)
assert.equal(summarize({authorization:'unknown'}).eligible,false)
assert.equal(summarize({rateLimits:limits,ordinaryUsageAllowed:false}).eligible,false)
assert.equal(summarize({rateLimits:{...limits,secondary:{...limits.secondary,usedPercent:100}}}).eligible,false)
assert.equal(summarize({rateLimits:{...limits,secondary:{...limits.secondary,resetsAt:1}}}).eligible,false)
assert.deepEqual(recommend([{...good,running:1},{...good,running:0},{eligible:false}]).map(r=>r.recommended),[false,true,false])
console.log('OK: quota windows, stale and blocked states, scheduling')
assert.equal(summarize({authorization:'reauth_required'}).eligible,false)
assert.equal(summarize({rateLimits:{primary:limits.primary}}).eligible,false)
const low=summarize({rateLimits:{...limits,secondary:{...limits.secondary,usedPercent:96}}})
assert.deepEqual(recommend([{...low,running:0},{...good,running:0}]).map(r=>r.recommended),[false,true])
assert.equal(recommend([summarize({authorization:'unknown'})])[0].recommended,false)
import {readWorkspace} from './usage.mjs'
const source={workspace:'one',access:'mock'}
const denied=await readWorkspace(source,true,false,async()=>({status:401}))
assert.equal(summarize(denied).authorization,'reauth_required')
const wrong=await readWorkspace(source,true,true,async()=>Response.json({
 account_id:'two',rate_limit:{},accounts:{one:{account:{account_id:'two',name:'wrong'}}}
}))
assert.equal(wrong.name,undefined)
assert.equal(summarize(wrong).authorization,'unknown')
console.log('OK: unified identities, coalesced desktop usage, workspace matching, expired access')

const candidate=(h,w,year=2024,running=0)=>({eligible:true,running,firstLoginAt:year+'-01-01T00:00:00Z',
 fiveHour:{remainingPercent:h},weekly:{remainingPercent:w}})
for(const [tier,h,w] of [['small',5,1],['medium',15,3],['large',35,8]]){
 for(const [x,y,match] of [[h,w,true],[h-1,w,false],[h,w-1,false]]){
  const [r]=recommend([candidate(x,y)])
  assert.equal(r.recommendedFor.includes(tier),match)
  assert.equal(r.recommended,r.recommendedFor.includes('medium'))
 }
}
// Weekly remaining affects eligibility only, even when five-hour values tie.
for(const [high,low] of [[8,100],[100,8]]){
 const rows=recommend([candidate(40,low),candidate(80,high)])
 assert.deepEqual(rows.map(r=>r.dispatchRank),[2,1])
 assert.deepEqual(rows.map(r=>r.recommendedFor),[[],['small','medium','large']])
}
assert.deepEqual(recommend([candidate(40,60),candidate(40,90)]).map(r=>r.dispatchRank),[1,2])
const ranked=recommend([candidate(99,99,2019,1),candidate(5,1,2020),candidate(15,3,2021),
 candidate(35,8,2022),candidate(60,10,2022),candidate(99,99,2023),{...candidate(100,100),firstLoginAt:null}])
assert.deepEqual(ranked.map(r=>r.recommendedFor),[[],['small'],['medium'],[],['large'],[],[]])
assert.deepEqual(ranked.map(r=>r.dispatchRank),[7,1,2,4,3,5,6])
assert.deepEqual(recommend([candidate(1,1),{eligible:false}]).map(r=>r.dispatchRank),[1,null])
assert.deepEqual(ranked.map(r=>r.priority.medium),[6,undefined,1,3,2,4,5])
assert.deepEqual(ranked[4].priority,{small:3,medium:2,large:1})
const reserve=recommend([{...candidate(100,100,2018),desktopCurrent:true},candidate(15,3,2026,2)])
assert.deepEqual(reserve.map(a=>a.dispatchRank),[2,1])
assert.deepEqual(reserve.map(a=>a.recommendedFor),[['large'],['small','medium']])
console.log('OK: all tier boundaries and running, age, quota ordering')
