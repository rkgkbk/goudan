import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'

function element(){
 return {children:[],textContent:'',append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items},setAttribute(){}}
}
const nodes={},requests=[]
const account={account:'team1',status:'signed_in',running:1,eligible:true,authorization:'verified'}
let desktop,identities,settings
const ctx=vm.createContext({
 window:{},
 localStorage:{value:'priority-large',getItem(){return this.value},setItem(k,v){this.value=v}},
 document:{querySelector:q=>nodes[q]??=element(),createElement:element},
 setTimeout(){},clearTimeout(){},prompt:()=> 'work',confirm:()=>true,alert:assert.fail,
 fetch:async(_,options)=>{
  requests.push(JSON.parse(options.body))
  return {ok:true,json:async()=>({accounts:[account],notice:'',desktop,identities,...settings})}
 }
})
vm.runInContext(fs.readFileSync(new URL('./ui.js',import.meta.url),'utf8'),ctx)
await ctx.window.onfocus()
assert.equal(nodes['#sort'].value,'priority')
assert.equal(ctx.localStorage.value,'priority')
assert.match(nodes['#desktop'].textContent,/后台待更新/)
assert.equal(nodes['#list'].children.length,1)
assert.match(nodes['#summary'].textContent,/1 个账号/)
assert.deepEqual(requests.map(r=>r.name),['state','state'])
desktop={result:'待命',running:0,locked:false,canSave:true,registered:true,unsafe:['team1'],accounts:[
 {ref:'first',current:true,unnamed:true,agents:[]},
 {ref:'second',alias:'other',current:false,shared:true,agents:['team1']},
 {ref:'third',alias:'safe',current:false,agents:[]}
]}
identities=desktop.accounts.map(a=>({...a,registered:true,agents:a.shared?[account]:[],fiveHour:{remainingPercent:45},weekly:{remainingPercent:28}}))
await ctx.window.onfocus()
function title(alias,agents){
 const info=ctx.card({alias,agents,email:'user@example.com'},desktop).children[0].children[0].children[1]
 return info.children.slice(0,alias||agents.length?2:1).map(x=>x.textContent).join(' · ')
}
assert.equal(title(null,[account]),'team1 · user@example.com')
assert.equal(title('team1',[account]),'team1 · user@example.com')
assert.equal(title('work',[account]),'team1 · work · user@example.com')
assert.equal(title(null,[]),'user@example.com')
const elements=node=>[node,...(node.children||[]).flatMap(elements)]
const sample={...account,dispatchRank:1,firstLoginAt:'2020-01-02T00:00:00Z',firstLoginEstimated:true,recommendedFor:['small','medium']}
const renderAgent=checkedAt=>elements(ctx.card({agents:[sample],checkedAt},desktop)).map(e=>e.textContent).join(' ')
assert.match(renderAgent(),/首次登录 .*2020.*估算.*调度优先级 1/)
assert.doesNotMatch(renderAgent('2020-01-03T00:00:00Z'),/调度优先级/)
console.log('OK: first login estimate, priority and stale rank suppression')
const buttons=elements(nodes['#list']).filter(b=>b.onclick)
assert.deepEqual(buttons.filter(b=>b.textContent==='切换到桌面并重启').map(b=>b.disabled),[true,false])
await buttons.find(b=>b.textContent==='设置别名').onclick()
assert.equal(requests.at(-2).name,'alias_desktop_account')
assert.equal(requests.at(-2).args.alias,'work')
assert.equal(requests.at(-2).args.ref,'first')
assert.equal(elements(nodes['#list']).filter(e=>e.max===100).length,6)
await buttons.find(b=>b.textContent.includes('添加为代理')).onclick()
assert.equal(requests.at(-2).name,'add_agent')
assert.equal(requests.at(-2).args.account,'work')
identities=undefined
desktop={error:'注册表异常',accounts:[]}
await ctx.window.onfocus()
assert.equal(nodes['#list'].children.length,1)
console.log('OK: legacy state, dispatch rendering, shared switch controls, save and error isolation')
const rows=[{agents:[]},{agents:[{account:'team10'}],loggedInAt:'2026-01-02T00:00:00Z'},{agents:[],alias:'team2',loggedInAt:'2026-01-01T00:00:00Z'}]
for(const [mode,order] of Object.entries({default:'012',recent:'120',oldest:'210',asc:'210',desc:'120'})){
 assert.equal(ctx.sorted(rows,mode).map(a=>rows.indexOf(a)).join(''),order)
}
assert.match(ctx.card(rows[1],{}).children[0].children[4].title,/2026/)
const dispatchRows=[{agents:[]},{agents:[{dispatchRank:2}]},
 {agents:[{dispatchRank:3},{dispatchRank:1,recommendedFor:[]}]},{agents:[{dispatchRank:null}]}]
assert.equal(ctx.sorted(dispatchRows,'priority').map(a=>dispatchRows.indexOf(a)).join(''),'2103')
console.log('OK: login date, sorting and best agent rank independent of task size')

const picker=nodes['#model']
assert.equal(picker.disabled,true)
settings={models:['a','b'],defaultModel:'b'}
await ctx.window.onfocus()
assert.equal(picker.disabled,false)
assert.equal(picker.value,'b')
assert.equal(picker.children[0].textContent,'跟随 CLI')
picker.value=settings.defaultModel=''
await picker.onchange()
assert.deepEqual(requests.at(-2),{name:'set_default_model',args:{model:''}})
console.log('OK: legacy model selector, saved selection and CLI reset')

const toggle=nodes['#autoDispatch']
assert.equal(toggle.disabled,true)
settings.autoDispatch=false
await ctx.window.onfocus()
assert.equal(toggle.disabled,false)
for(const enabled of [true,false]){
 toggle.checked=settings.autoDispatch=enabled
 await toggle.onchange()
 assert.deepEqual(requests.at(-2),{name:'set_auto_dispatch',args:{enabled}})
 assert.equal(toggle.checked,enabled)
}
console.log('OK: automatic dispatch toggle')

settings.selectedWorkspace={name:'Studio',readOnly:true}
await ctx.window.onfocus()
assert.equal(nodes['#current'].textContent,'Studio（只读）')
const selectedRow=elements(nodes['#list'].children[0])
assert.match(selectedRow.map(e=>e.textContent).join(' '),/当前选中工作区 只读 Studio 额度未知/)
assert.ok(selectedRow.every(e=>!e.onclick&&e.max!==100))
delete settings.selectedWorkspace
await ctx.window.onfocus()
assert.doesNotMatch(nodes['#current'].textContent,/Studio/)
console.log('OK: read-only selected workspace and reset')
identities=[{agents:[account],name:'New workspace',current:true}]
await ctx.window.onfocus()
assert.equal(nodes['#current'].textContent,'New workspace')
