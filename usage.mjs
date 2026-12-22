import {spawn} from 'node:child_process'
import readline from 'node:readline'

export function query(cli,options){
 return new Promise(resolve=>{
  const child=spawn(cli,['app-server','--listen','stdio://'],options)
  const send=(method,id,params={})=>child.stdin.write(JSON.stringify({method,id,params})+'\n')
  const timeout=setTimeout(()=>finish({authorization:'unknown'}),12000)
  let done=false
  function finish(data){
   if(done)return
   done=true;clearTimeout(timeout);child.stdin.end();child.kill();resolve(data)
  }
  const failed=()=>finish({authorization:'unknown'})
  child.stderr.resume()
  child.on('error',failed);child.on('close',failed);child.stdin.on('error',failed)
  readline.createInterface({input:child.stdout}).on('line',line=>{
   if(done)return
   let msg
   try{msg=JSON.parse(line)}catch{return}
   if(msg.id===1&&msg.result){
    child.stdin.write('{"method":"initialized","params":{}}\n')
    send('account/rateLimits/read',2)
   }else if(msg.id===2){
    const result=msg.result
    if(result)return finish(result)
    const denied=/\b401\b|unauthorized|invalid_grant|token.*(?:expired|revoked)|not logged in/i.test(msg.error?.message)
    finish({authorization:denied?'reauth_required':'unknown'})
   }else if(msg.id===1)failed()
  })
  send('initialize',1,{clientInfo:{name:'codex_manager',version:'1.0.0'}})
 })
}

export function summarize(data,now=Date.now()){
 const limit=data.rateLimitsByLimitId?.codex??data.rateLimits
 const checkedAt=new Date(now).toISOString()
 if(!limit)return {checkedAt,authorization:data.authorization||'unknown',eligible:false}
 function window(minutes){
  const w=[limit.primary,limit.secondary].find(w=>w?.windowDurationMins===minutes)
  if(!Number.isFinite(w?.usedPercent))return null
  const reset=w.resetsAt>0?w.resetsAt*1000:null
  return {remainingPercent:Math.max(0,Math.min(100,100-w.usedPercent)),resetsAt:reset?new Date(reset).toISOString():null}
 }
 const fiveHour=window(300),weekly=window(10080)
 const allowed=data.ordinaryUsageAllowed!==false&&!limit.spendControlReached&&!limit.rateLimitReachedType
 const eligible=allowed&&[fiveHour,weekly].every(w=>w?.remainingPercent>0&&(!w.resetsAt||Date.parse(w.resetsAt)>now))
 return {authorization:'verified',checkedAt,plan:limit.planType==='team'?'Business':limit.planType,
  fiveHour,weekly,resetCredits:data.rateLimitResetCredits?.availableCount??null,
  credits:limit.credits?.unlimited?'unlimited':limit.credits?.balance??null,eligible}
}

export function recommend(rows){
 const first=r=>r.firstLoginAt?Date.parse(r.firstLoginAt):Infinity
 const ranked=rows.filter(r=>r.eligible).sort((a,b)=>Number(!!a.desktopCurrent)-Number(!!b.desktopCurrent)||a.running-b.running||
  first(a)-first(b)||
  b.fiveHour.remainingPercent-a.fiveHour.remainingPercent)
 const ranks=new Map(ranked.map((r,i)=>[r,i+1]))
 const tiers=[['small',5,1],['medium',15,3],['large',35,8]]
 const priorities=new Map(rows.map(r=>[r,{}]))
 for(const [tier,h,w] of tiers){
  let rank=0
  for(const r of ranked){
   if(r.fiveHour.remainingPercent>=h&&r.weekly.remainingPercent>=w)priorities.get(r)[tier]=++rank
  }
 }
 return rows.map(r=>{
  const priority=priorities.get(r)
  const recommendedFor=Object.keys(priority).filter(tier=>priority[tier]===1)
  return {...r,dispatchRank:ranks.get(r)??null,priority,recommendedFor,recommended:recommendedFor.includes('medium')}
 })
}

// Fixed origin, no redirects, no refresh token, no writes to any CODEX_HOME.
export async function readWorkspace(source,needLimits,needName,request=fetch){
 const {workspace,access}=source
 if(!access)return {}
 async function get(route){
  try{
   const response=await request('https://chatgpt.com/backend-api/'+route,{
    headers:{Authorization:'Bearer '+access,'ChatGPT-Account-Id':workspace},
    redirect:'error',signal:AbortSignal.timeout(8000)})
   if(response.status===401)return {denied:true}
   if(response.ok)return await response.json()
  }catch{}
 }
 const [data,profile]=await Promise.all([needLimits&&get('wham/usage'),needName&&get('accounts/check/v4-2023-04-27')])
 const account=profile?.accounts?.[workspace]?.account
 const name=account&&(!account.account_id||account.account_id===workspace)?account.name:undefined
 const limit=data?.rate_limit
 if(!limit||data.account_id&&data.account_id!==workspace)return {name,authorization:data?.denied?'reauth_required':'unknown'}
 const window=w=>w&&({windowDurationMins:w.limit_window_seconds/60,usedPercent:w.used_percent,resetsAt:w.reset_at})
 return {name,ordinaryUsageAllowed:limit.allowed!==false&&!limit.limit_reached,
  rateLimits:{planType:data.plan_type,primary:window(limit.primary_window),secondary:window(limit.secondary_window)}}
}
