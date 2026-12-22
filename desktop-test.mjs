import fs from 'node:fs'
import assert from 'node:assert/strict'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {desktop} from './desktop.mjs'
const home=fs.mkdtempSync(tmpdir()+'/desk-'),dir=home+'/.codex',root=home+'/manager'
const env={HOME:home,CODEX_HOME:dir,PATH:'/opt/homebrew/bin:/usr/bin:/bin'}
function fake(id,refresh){
 const t='x.'+Buffer.from(JSON.stringify({email:id+'@example.invalid',sub:id,'https://api.openai.com/auth':{chatgpt_account_id:id,chatgpt_user_id:'user',chatgpt_plan_type:'plus'},exp:2200000000})).toString('base64url')+'.x'
 return JSON.stringify({auth_mode:'chatgpt',tokens:{account_id:id,id_token:t,access_token:t,refresh_token:refresh}})
}
const accountDir=a=>root+'/accounts/'+a
try{
 for(const p of [dir,accountDir('one'),home+'/.local/bin'])fs.mkdirSync(p,{recursive:true})
 const cli=(...args)=>execFileSync('/opt/homebrew/bin/codex-auth',args,{env,cwd:home,stdio:'ignore'})
 fs.writeFileSync(home+'/fake.json',fake('alpha','desktop-secret'))
 fs.copyFileSync(home+'/fake.json',dir+'/auth.json')
 const agent=accountDir('one')+'/auth.json'
 fs.writeFileSync(agent,fake('beta','agent-secret'))
 const login=id=>fs.writeFileSync(home+'/.local/bin/codex',`#!/bin/sh
echo '${fake(id,'separate-secret')}' > "$CODEX_HOME/auth.json"`,{mode:0o700})
 let state='on',fail=false,refuse=false,events=[]
 const app={state:async()=>state,quit:async()=>{events.push('quit');if(refuse)throw Error();state='off'},open:async()=>{events.push('open');if(fail){fail=false;throw Error()}state='on'}}
 const d=desktop({home,root,env,accountDir,busy:()=>0,app})
 assert.equal(await d.begin('alpha',undefined,'save'),true,d.view().result)
 assert.equal(d.view().current,'alpha')
 login('wrong')
 assert.equal(await d.begin('beta','one'),false)
 login('beta')
 assert.equal(await d.begin('beta','one'),true,d.view().result)
 assert.deepEqual(d.view().accounts.find(a=>a.alias==='beta').agents,['one'])
 assert.equal(d.view().current,'alpha')
 for(const q of ['1','be','-','alpha','BETA'])assert.throws(()=>d.begin(q))
 refuse=true
 assert.equal(await d.begin('beta'),false)
 assert.equal(d.view().current,'alpha')
 refuse=false
 const original=app.quit,registry=dir+'/accounts/registry.json'
 const saved=fs.readFileSync(registry,'utf8')
 app.quit=async()=>{await original();fs.appendFileSync(registry,' ')}
 assert.equal(await d.begin('beta'),false)
 assert.equal(fs.readFileSync(registry,'utf8'),saved+' ')
 assert.equal(d.view().current,'alpha')
 app.quit=original
 fail=true
 const before=fs.readFileSync(dir+'/auth.json')
 assert.equal(await d.begin('beta'),false)
 assert.match(d.view().result,/已回滚/)
 assert.deepEqual(fs.readFileSync(dir+'/auth.json'),before)
 assert.equal(state,'on')
 events=[]
 const pending=d.begin('beta')
 assert.throws(()=>d.begin('beta'))
 assert.equal(await pending,true,d.view().result)
 assert.deepEqual(events,['quit','open'])
 assert.equal(d.view().current,'beta')
 assert(!JSON.stringify(d.view()).includes('secret'))
 assert.equal(fs.readFileSync(agent,'utf8'),fake('beta','agent-secret'))
 fs.copyFileSync(dir+'/auth.json',agent)
 assert.throws(()=>d.begin('alpha'),/共享/)
 // Active beta is shared. Reauthorize the desktop only.
 const untouched=fs.readFileSync(agent,'utf8')
 login('beta')
 fs.writeFileSync(home+'/.local/bin/codex',fs.readFileSync(home+'/.local/bin/codex','utf8').replace('separate-secret','fresh-desktop'))
 assert.equal(await d.begin(undefined,undefined,'separate',d.view().accounts.find(a=>a.current).ref),true,d.view().result)
 assert.equal(fs.readFileSync(agent,'utf8'),untouched)
 assert.deepEqual(d.view().unsafe,[])
 const active=dir+'/auth.json'
 const unregistered=JSON.parse(fake('gamma','g'))
 delete unregistered.tokens.account_id
 fs.writeFileSync(active,JSON.stringify(unregistered))
 const previous=fs.readFileSync(active,'utf8')
 assert.equal(d.view().registered,false)
 assert.equal(await d.begin('gamma',undefined,'save'),true,d.view().result)
 assert.equal(fs.readFileSync(active,'utf8'),previous)
 assert.throws(()=>d.begin('other',undefined,'save'))
 for(const id of ['delta','epsilon']){
  fs.writeFileSync(home+'/fake.json',fake(id,id+'-secret'))
  cli('import',home+'/fake.json')
 }
 fs.copyFileSync(home+'/fake.json',active)
 const archive=id=>dir+'/accounts/'+Buffer.from('user::'+id).toString('base64url')+'.auth.json'
 fs.copyFileSync(archive('delta'),agent)
 const unnamed=d.view().accounts.filter(a=>a.unnamed)
 assert.equal(unnamed.length,2)
 assert.equal(d.view().agents[0].linked,true)
 assert.equal(d.view().registered,true)
 assert.throws(()=>d.begin('ALPHA',undefined,'save'))
 assert.equal(await d.begin('epsilon',undefined,'save'),true,d.view().result)
 assert.equal(d.view().current,'epsilon')
 const delta=unnamed.find(a=>!a.current)
 assert.equal(delta.shared,true)
 assert.equal(await d.begin('delta',undefined,'alias',delta.ref),true,d.view().result)
 assert.throws(()=>d.begin('new',undefined,'alias',delta.ref))
 assert.throws(()=>d.begin('delta'),/共享/)
 assert.equal(await d.begin('alpha'),true,d.view().result)
 assert.equal(d.view().current,'alpha')
 const savedAgent=fs.readFileSync(agent,'utf8')
 login('wrong')
 assert.equal(await d.begin(undefined,undefined,'separate',delta.ref),false)
 assert.equal(fs.readFileSync(archive('delta'),'utf8'),savedAgent)
 login('delta')
 events=[]
 assert.equal(await d.begin(undefined,undefined,'separate',delta.ref),true,d.view().result)
 assert.deepEqual(events,[])
 assert.equal(fs.readFileSync(agent,'utf8'),savedAgent)
 assert.deepEqual(d.view().unsafe,[])
 const target=d.view().accounts.find(a=>a.current)
 login('wrong')
 assert.equal(await d.begin(undefined,'new','agent',target.ref),false)
 assert.equal(fs.existsSync(accountDir('new')),false)
 login('alpha')
 assert.equal(await d.begin(undefined,'new','agent',target.ref),false) // reused refresh
 fs.writeFileSync(home+'/.local/bin/codex',`#!/bin/sh
echo '${fake('alpha','independent')}' > "$CODEX_HOME/auth.json"`)
 assert.equal(await d.begin(undefined,'new','agent',target.ref),true,d.view().result)
 assert.throws(()=>d.begin(undefined,'new','agent',target.ref))
 assert.ok(d.view().agents.some(a=>a.account==='new'&&a.current))
 assert.deepEqual(events,[])
 console.log('OK: save, unnamed identities, collision, unrelated switch, independent login')
 console.log('OK: isolated 0.4.1, linking, exact alias, quit refusal, rollback, restart, lock and shared refresh guard')
}finally{fs.rmSync(home,{recursive:true,force:true})}
