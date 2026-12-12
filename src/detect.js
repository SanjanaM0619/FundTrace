// Deterministic fraud rules. No AI, no network. Input = data.json, output = flags + derived tables.
// ---- CONFIG: every threshold/weight added for the mixed-account, stoppable and case features lives here (shown on screen in "Assumptions").
export const CONFIG={
  // Feature 1: separability check
  MIXED_INTERLEAVE_LIMIT:2,          // rule (a): MORE than this many non-fraud txs (in or out) after the first fraud credit => MIXED
  MIXED_RATIO:0.8,                   // rule (b): lowest running balance < MIXED_RATIO x fraud-linked => MIXED
  MIXED_B_FROM:'lastFraudCredit',    // where rule (b) starts looking: 'lastFraudCredit' (default) or 'firstFraudCredit' (literal reading). See checkSeparable().
  // Feature 3: case risk score = min(100, sum of weights of the rule types present + hop bonus)
  WEIGHTS:{cycle:30,structuring:25,dormant:20,kyc:15},
  HOP_MAX_BONUS:10,                  // bonus is up to this many points...
  HOP_FAST_MIN:60,                   // ...when the fastest hop in the case is under this many minutes (linear: 0 min = full bonus)
};
const H=36e5,D=864e5,LIMIT=50000,NEAR=0.8*LIMIT;
const ts=x=>new Date(x.timestamp).getTime(), mins=ms=>Math.round(ms/6e4);
const idCmp=(a,b)=>a<b?-1:a>b?1:0, byTsId=(a,b)=>ts(a)-ts(b)||idCmp(a.id||'',b.id||'');
// inr: Indian rupee format with lakh/crore grouping, e.g. 950000 -> 'Rs 9,50,000', 12345678 -> 'Rs 1,23,45,678'.
// Grouping is done by hand (last 3 digits, then pairs) so the result never depends on the browser/Node ICU locale data.
export const inr=n=>{const r=Math.round(n),d=String(Math.abs(r)),h=d.slice(-3),t=d.slice(0,-3);
  return (r<0?'-':'')+'Rs '+(t?t.replace(/\B(?=(\d{2})+(?!\d))/g,',')+','+h:h)};
const sum=a=>(a||[]).reduce((s,x)=>s+x.amount,0);

export function detect({accounts,transactions}){
  const tx=[...transactions].sort(byTsId),acc=Object.fromEntries(accounts.map(a=>[a.id,a]));
  const out={},inn={};tx.forEach(x=>{(out[x.from]??=[]).push(x);(inn[x.to]??=[]).push(x)});
  const flags=[],add=f=>flags.push({...f,id:flags.length});

  // RULE 1: cycles. Large transfers (>=100k), time-ordered, closing back on the start within 24h.
  const adj={};tx.filter(x=>x.amount>=1e5).forEach(x=>(adj[x.from]??=[]).push(x));
  const seen=new Set();
  const dfs=(start,path,txs)=>{const last=txs[txs.length-1];
    for(const e of adj[path[path.length-1]]||[]){
      if(txs.length&&(ts(e)<ts(last)||ts(e)-ts(txs[0])>D))continue;
      if(e.to===start&&path.length>=3){const key=[...path].sort().join();
        if(!seen.has(key)){seen.add(key);const all=[...txs,e],m=mins(ts(e)-ts(all[0])),p=[...path,start].join(' → ');
          add({rule:'Cycle detection',accounts:path,related:[],txIds:all.map(x=>x.id),w:40,
            nums:{amount:all[0].amount,hops:all.length,minutes:m,path:p},
            why:`Funds returned to origin via ${p}: ${inr(all[0].amount)} looped across ${path.length} accounts in ${m} min.`});}}
      else if(!path.includes(e.to)&&path.length<6&&e.to>start)dfs(start,[...path,e.to],[...txs,e]);}};
  Object.keys(adj).forEach(s=>dfs(s,[s],[]));

  // RULE 2: structuring. >=5 transfers in [40k,50k) from one sender inside a 24h window.
  Object.entries(out).forEach(([id,list])=>{const n=list.filter(x=>x.amount<LIMIT&&x.amount>=NEAR);
    for(let i=0;i<n.length;){let j=i;while(j+1<n.length&&ts(n[j+1])-ts(n[i])<=D)j++;
      if(j-i+1>=5){const w=n.slice(i,j+1),tot=sum(w),rec=[...new Set(w.map(x=>x.to))],hrs=+((ts(w[w.length-1])-ts(w[0]))/H).toFixed(1);
        const src=(inn[id]||[]).filter(x=>ts(x)<=ts(w[0])&&ts(w[0])-ts(x)<=D).sort((a,b)=>b.amount-a.amount||byTsId(a,b))[0];
        add({rule:'Structuring (smurfing)',accounts:[id],related:rec,txIds:[...(src?[src.id]:[]),...w.map(x=>x.id)],w:35,
          nums:{count:w.length,total:tot,recipients:rec.length,hours:hrs,source:src?src.amount:0},
          why:`${w.length} transfers each below ${inr(LIMIT)} (total ${inr(tot)}) to ${rec.length} accounts within ${hrs} h`+(src?`, right after receiving ${inr(src.amount)}.`:'.')});
        i=j+1;}else i++;}});

  // RULE 3: dormant spike. First activity >180 days after lastActiveDate, then >=200k inflow within 24h.
  accounts.forEach(a=>{const all=[...(out[a.id]||[]),...(inn[a.id]||[])].sort(byTsId);if(!all.length)return;
    const gap=Math.floor((ts(all[0])-new Date(a.lastActiveDate).getTime())/D),burst=all.filter(x=>ts(x)-ts(all[0])<=D),vol=sum(burst.filter(x=>x.to===a.id));
    if(gap>180&&vol>=2e5)add({rule:'Dormant spike',accounts:[a.id],related:[...new Set(burst.filter(x=>x.from===a.id).map(x=>x.to))],txIds:burst.map(x=>x.id),w:35,
      nums:{days:gap,last:a.lastActiveDate,volume:vol},why:`Inactive ${gap} days (last active ${a.lastActiveDate}), then received ${inr(vol)} within 24h.`});});

  // RULE 4: KYC mismatch. Inflow in the trailing 30 days > 3x declared monthly income.
  const end=ts(tx[tx.length-1]);
  accounts.forEach(a=>{const w=(inn[a.id]||[]).filter(x=>end-ts(x)<=30*D),f=sum(w);
    if(typeof a.declaredMonthlyIncome==='number'&&a.declaredMonthlyIncome>0&&f>3*a.declaredMonthlyIncome)add({rule:'KYC mismatch',accounts:[a.id],related:[],txIds:w.map(x=>x.id),w:30,
      nums:{inflow:f,declared:a.declaredMonthlyIncome,ratio:+(f/a.declaredMonthlyIncome).toFixed(1)},
      why:`30-day inflow ${inr(f)} is ${(f/a.declaredMonthlyIncome).toFixed(1)}x declared monthly income ${inr(a.declaredMonthlyIncome)} (limit 3x).`});});

  // RULE 5: pass-through ratio = sent onward / received (only when received >= 200k).
  const pass={};
  accounts.forEach(a=>{const r=sum(inn[a.id]),s=sum(out[a.id]);pass[a.id]={recv:r,sent:s,ratio:r?s/r:0};
    if(r>=2e5&&s/r>=0.9)add({rule:'Pass-through ratio',accounts:[a.id],related:[],txIds:[],w:15,nums:{received:r,sent:s,ratio:+(s/r).toFixed(2)},
      why:`Received ${inr(r)}, sent onward ${inr(s)} (${Math.round(s/r*100)}%).`});});

  // RULE 6: hop speed = minutes from a transfer arriving to the receiver's next outbound transfer. Flag <30 min on >=100k.
  const hop={};tx.forEach(x=>{const nx=(out[x.to]||[]).find(y=>ts(y)>=ts(x)&&y.id!==x.id&&ts(y)-ts(x)<=D);hop[x.id]=nx?mins(ts(nx)-ts(x)):null});
  accounts.forEach(a=>{const c=(inn[a.id]||[]).filter(x=>x.amount>=1e5&&hop[x.id]!==null&&hop[x.id]<30).sort((p,q)=>hop[p.id]-hop[q.id]||byTsId(p,q))[0];
    if(c)add({rule:'Hop speed',accounts:[a.id],related:[],txIds:[],w:10,nums:{minutes:hop[c.id],amount:c.amount},
      why:`Forwarded funds ${hop[c.id]} min after receiving ${inr(c.amount)}.`});});

  // Fraud trail = transactions used by rules 1-4. Risk score = sum of flag weights (related accounts get 20).
  const TR=new Set(['Cycle detection','Structuring (smurfing)','Dormant spike','KYC mismatch']);
  const trailIds=new Set(flags.filter(f=>TR.has(f.rule)).flatMap(f=>f.txIds)),trail=tx.filter(x=>trailIds.has(x.id));
  const score={},byAcc={};
  flags.forEach(f=>[[f.accounts,f.w],[f.related,20]].forEach(([l,w])=>l.forEach(id=>{score[id]=(score[id]||0)+w;(byAcc[id]??=[]).push(f)})));
  const risk=Object.fromEntries(Object.entries(score).map(([id,v])=>[id,{score:v,level:v>=45?'high':v>=15?'med':'low'}]));
  // LEDGER (Features 1 & 2): per-account time-ordered events + a derived opening balance (see ledgerFor).
  const ledger=Object.fromEntries(accounts.map(a=>[a.id,ledgerFor(a.id,a.balance,[...(inn[a.id]||[]),...(out[a.id]||[])],trailIds)]));
  // Hold panel: fraud-linked = min(trail inbound, balance); hold = fraud-linked; legit untouched = balance - hold.
  // FEATURE 1: if the account is too mixed to separate, there is no precise hold: hold=0 (so it is excluded from hold totals) and legit=null.
  const holds=Object.keys(byAcc).map(id=>{const ti=sum((inn[id]||[]).filter(x=>trailIds.has(x.id)));
    return{id,name:acc[id].name,...computeHold(ledger[id],ti,acc[id].balance)}}).sort((a,b)=>b.fraudLinked-a.fraudLinked);
  return{flags,trail,trailIds,risk,byAcc,holds,hop,pass,ledger,tx};
}


// ======================= FEATURE 1: separability =======================
// ledgerFor: all of one account's transactions in time order with a running balance.
// data.json only stores the CURRENT balance, so the opening balance is derived: opening = balance - (total in) + (total out).
// Ties on timestamp: credits are processed before debits. Each event: {id,t,amt,d:+1 credit/-1 debit,fraud:on-trail?,peer}.
export function ledgerFor(id,balance,txs,trailIds){
  const ev=txs.filter(x=>x.from!==x.to).map(x=>({id:x.id,t:ts(x),amt:x.amount,d:x.to===id?1:-1,fraud:trailIds.has(x.id),peer:x.to===id?x.from:x.to}))
    .sort((p,q)=>p.t-q.t||q.d-p.d||idCmp(p.id||'',q.id||''));
  return{opening:balance-ev.reduce((s,e)=>s+e.d*e.amt,0),events:ev};
}
// checkSeparable: can the fraud money in this account be told apart from the customer's own money?
// MIXED if (a) more than MIXED_INTERLEAVE_LIMIT non-fraud txs (in or out) happen after the FIRST fraud credit, or
//          (b) the lowest running balance is below MIXED_RATIO x fraudLinked (fraud money was largely dispersed).
// Rule (b) window: with MIXED_B_FROM='lastFraudCredit' the minimum is taken from the LAST fraud credit onwards (balance right after it included),
// i.e. from the moment all the fraud-linked money could be in the account. The literal 'firstFraudCredit' reading wrongly marks every mule that
// simply accumulates several fraud credits (balance right after credit #1 is naturally small). Flip the config value to get the literal rule.
export function checkSeparable(L,fraudLinked,cfg=CONFIG){
  const ev=L.events,isFC=e=>e.d>0&&e.fraud,first=ev.findIndex(isFC);
  if(first<0)return{mixed:false,a:false,b:false,nonFraud:0,minBal:null,threshold:null,fraudLinked,reasons:[]};   // no fraud credit => nothing to separate
  let b=L.opening;const run=ev.map(e=>(b+=e.d*e.amt));
  const last=ev.map(isFC).lastIndexOf(true),from=cfg.MIXED_B_FROM==='firstFraudCredit'?first:last;
  const nonFraud=ev.slice(first+1).filter(e=>!e.fraud).length,minBal=Math.min(...run.slice(from)),threshold=cfg.MIXED_RATIO*fraudLinked;
  const a=nonFraud>cfg.MIXED_INTERLEAVE_LIMIT,bb=minBal<threshold,reasons=[];
  if(a)reasons.push(`Rule a: ${nonFraud} non-fraud transactions after the first fraud credit (limit ${cfg.MIXED_INTERLEAVE_LIMIT}).`);
  if(bb)reasons.push(`Rule b: lowest balance after the ${cfg.MIXED_B_FROM==='firstFraudCredit'?'first':'last'} fraud credit was ${inr(minBal)}, below ${cfg.MIXED_RATIO*100}% of fraud-linked ${inr(fraudLinked)} (= ${inr(threshold)}).`);
  return{mixed:a||bb,a,b:bb,nonFraud,minBal,threshold,fraudLinked,reasons};
}

// ======================= HOLD MATHS (pure, unit-tested) =======================
// computeHold: the per-account hold row. This is the exact maths detect() used inline before; it is a function now so tests can call it.
//   fraudLinked = min(fraud-trail inbound, current balance)         <- capped at balance
//   separable   : hold = fraudLinked, legit untouched = balance - hold   (so hold + legit = balance, always)
//   mixed       : hold = 0 (no precise hold), legit = null (excluded from hold / legit totals)
export function computeHold(L,trailIn,balance,cfg=CONFIG){
  const fraudLinked=Math.min(trailIn,balance),sep=checkSeparable(L,fraudLinked,cfg);
  return{trailIn,balance,fraudLinked,sep,mixed:sep.mixed,hold:sep.mixed?0:fraudLinked,legit:sep.mixed?null:balance-fraudLinked};
}
// headlineTotals: the numbers in the top strip for ANY list of hold rows (all accounts, or one case's accounts).
//   hold and legit count SEPARABLE accounts only; sepBalance is their balance so hold + legit must equal it.
export function headlineTotals(holds){
  const add=(a,f)=>a.reduce((s,x)=>s+f(x),0),sepA=holds.filter(h=>!h.mixed);
  return{fraudLinked:add(holds,h=>h.fraudLinked),hold:add(holds,h=>h.hold),legit:add(sepA,h=>h.legit),review:holds.length-sepA.length,sepBalance:add(sepA,h=>h.balance)};
}
// reconcileHolds: returns a list of problems (empty = all good). Used by a dev-only console.error check in the app and by the tests.
//   per separable account: hold + legit === balance (and 0 <= hold <= balance); in total: sum hold + sum legit === sum of separable balances.
export function reconcileHolds(holds){
  const bad=[];
  holds.filter(h=>!h.mixed).forEach(h=>{
    if(h.hold+h.legit!==h.balance)bad.push(`${h.id}: hold ${h.hold} + legit ${h.legit} = ${h.hold+h.legit}, but balance is ${h.balance}`);
    if(h.hold<0||h.hold>h.balance)bad.push(`${h.id}: hold ${h.hold} is outside 0..balance (${h.balance})`)});
  const t=headlineTotals(holds);
  if(t.hold+t.legit!==t.sepBalance)bad.push(`TOTAL: hold ${t.hold} + legit ${t.legit} = ${t.hold+t.legit}, but separable balance is ${t.sepBalance}`);
  return bad;
}

// ======================= FEATURE 2: stoppable amount =======================
// remainingAt: one account's fraud position at time T (ms).
//   fin/fout = fraud-trail credits/debits up to T; remaining = clamp(fin - fout, 0, current balance); balance = running balance at T.
//   dispersed = fraud money that arrived, was not forwarded on the trail, and is no longer in the account (left through non-trail debits).
export function remainingAt(L,T){
  let bal=L.opening,fin=0,fout=0;
  for(const e of L.events){if(e.t>T)break;bal+=e.d*e.amt;if(e.fraud){if(e.d>0)fin+=e.amt;else fout+=e.amt}}
  const net=Math.max(fin-fout,0),remaining=Math.min(net,Math.max(bal,0));
  return{fin,fout,balance:bal,remaining,dispersed:net-remaining};
}
// stoppableAt: a case's position at time T.
//   stoppable   = sum of remaining fraud money over the case's accounts.
//   movedOut    = fraud that has left the case's accounts = trail debits to accounts outside the case + dispersed fraud money (see remainingAt).
//   pct         = stoppable / (stoppable + movedOut), null while there is nothing to measure.
export function stoppableAt(ledger,trailTx,c,T){
  const inCase=new Set(c.accounts);let stoppable=0,dispersed=0,received=0,leftTrail=0;
  c.accounts.forEach(id=>{const L=ledger[id];if(!L)return;const r=remainingAt(L,T);stoppable+=r.remaining;dispersed+=r.dispersed;received+=r.fin});
  trailTx.forEach(x=>{if(ts(x)<=T&&c.txIds.includes(x.id)&&inCase.has(x.from)&&!inCase.has(x.to))leftTrail+=x.amount});
  const movedOut=dispersed+leftTrail;
  return{stoppable,movedOut,dispersed,leftTrail,received,pct:stoppable+movedOut>0?stoppable/(stoppable+movedOut):null};
}

// ======================= FEATURE 3: alert-to-case grouping =======================
const CASE_RULE={'Cycle detection':'cycle','Structuring (smurfing)':'structuring','Dormant spike':'dormant','KYC mismatch':'kyc'};
const CASE_LABEL={cycle:'Cycle',structuring:'Structuring',dormant:'Dormant spike',kyc:'KYC mismatch'};
// groupCases: union-find over three kinds of node (accounts 'a:', transactions 't:', flags 'f:').
// A flag is united with every account it lists (accounts + related) and every transaction it used; a transaction is united with its two
// endpoint accounts. So two flags end up in one case when they share an account OR a transaction (directly or through a chain).
// Only the four case rules (cycle, structuring, dormant spike, KYC) create cases; pass-through / hop-speed flags are attached afterwards
// as supporting evidence when all their accounts belong to the case. Cases are sorted by risk (highest first) and numbered CASE-01...
export function groupCases({flags,tx,hop,holds},cfg=CONFIG){
  const txById=Object.fromEntries(tx.map(x=>[x.id,x])),P={};
  const find=k=>{if(P[k]===undefined)P[k]=k;return P[k]===k?k:(P[k]=find(P[k]))},uni=(a,b)=>{P[find(a)]=find(b)};
  const cf=flags.filter(f=>CASE_RULE[f.rule]);
  cf.forEach(f=>{const fk='f:'+f.id;find(fk);
    [...f.accounts,...f.related].forEach(a=>uni(fk,'a:'+a));
    f.txIds.forEach(t=>{uni(fk,'t:'+t);const x=txById[t];if(x){uni('t:'+t,'a:'+x.from);uni('t:'+t,'a:'+x.to)}})});
  const groups={};cf.forEach(f=>(groups[find('f:'+f.id)]??=[]).push(f));
  const cases=Object.values(groups).map(fl=>{
    const accounts=[...new Set(fl.flatMap(f=>[...f.accounts,...f.related,...f.txIds.flatMap(t=>txById[t]?[txById[t].from,txById[t].to]:[])]))].sort();
    const txIds=[...new Set(fl.flatMap(f=>f.txIds))],aset=new Set(accounts);
    const support=flags.filter(f=>!CASE_RULE[f.rule]&&f.accounts.every(a=>aset.has(a)));
    // score: each rule TYPE present counts once + hop bonus from the fastest hop (minutes) among the case's transactions
    const types=[...new Set(fl.map(f=>CASE_RULE[f.rule]))],parts=types.map(t=>({label:CASE_LABEL[t]+' flag',pts:cfg.WEIGHTS[t]}));
    const hops=txIds.map(t=>hop[t]).filter(m=>m!=null&&m<cfg.HOP_FAST_MIN),fast=hops.length?Math.min(...hops):null;
    if(fast!==null)parts.push({label:`Fast hop (${fast} min, under ${cfg.HOP_FAST_MIN})`,pts:Math.round(cfg.HOP_MAX_BONUS*(cfg.HOP_FAST_MIN-fast)/cfg.HOP_FAST_MIN)});
    const raw=parts.reduce((s,x)=>s+x.pts,0);
    return{flags:fl,flagIds:fl.map(f=>f.id),supportIds:support.map(f=>f.id),allFlagIds:[...fl,...support].map(f=>f.id),accounts,txIds,types,
      breakdown:parts,rawScore:raw,score:Math.min(100,raw),
      fraudLinked:holds.filter(h=>aset.has(h.id)).reduce((s,h)=>s+h.fraudLinked,0)};
  }).sort((p,q)=>q.score-p.score||p.accounts[0].localeCompare(q.accounts[0]));
  cases.forEach((c,i)=>c.id='CASE-'+String(i+1).padStart(2,'0'));
  return cases;
}

// Narrative: every sentence is a template filled from a detection result.
// FEATURE 3: narrate(R, c) writes the narrative for ONE case c (from groupCases); narrate(R) with no case keeps the original all-flags behaviour.
export function narrate(R,c){
  const S=[],FL=c?R.flags.filter(x=>c.allFlagIds.includes(x.id)):R.flags,HL=c?R.holds.filter(h=>c.accounts.includes(h.id)):R.holds;
  const f=r=>FL.filter(x=>x.rule===r),pc=n=>Math.round(n*100)+'%';
  if(c)S.push(`${c.id} groups ${c.flags.length} flag${c.flags.length>1?'s':''} (${c.flags.map(x=>x.rule).join(', ')}) across ${c.accounts.length} accounts, with a total fraud-linked amount of ${inr(c.fraudLinked)} and a risk score of ${c.score}/100.`);
  f('Cycle detection').forEach(x=>S.push(`Account ${x.accounts[0]} sent ${inr(x.nums.amount)} through ${x.accounts.length-1} accounts in ${x.nums.minutes} minutes, and the funds returned to it (${x.nums.path}).`));
  f('Structuring (smurfing)').forEach(x=>S.push(`Account ${x.accounts[0]} split ${inr(x.nums.total)} into ${x.nums.count} transfers, each below ${inr(LIMIT)}, to ${x.nums.recipients} accounts within ${x.nums.hours} hours`+(x.nums.source?`, after receiving ${inr(x.nums.source)}.`:'.')));
  f('Dormant spike').forEach(x=>S.push(`Account ${x.accounts[0]} was inactive for ${x.nums.days} days (last active ${x.nums.last}), then received ${inr(x.nums.volume)} within 24 hours.`));
  f('KYC mismatch').forEach(x=>S.push(`Account ${x.accounts[0]} received ${inr(x.nums.inflow)} in 30 days against a declared monthly income of ${inr(x.nums.declared)} (${x.nums.ratio}x).`));
  const p=f('Pass-through ratio');if(p.length)S.push(`Accounts ${p.map(x=>x.accounts[0]).join(', ')} each forwarded at least ${pc(Math.min(...p.map(x=>x.nums.ratio)))} of the funds they received.`);
  const h=f('Hop speed').sort((a,b)=>a.nums.minutes-b.nums.minutes)[0];if(h)S.push(`The fastest hop was ${h.nums.minutes} minutes at account ${h.accounts[0]} (${inr(h.nums.amount)}).`);
  // FEATURE 1: the hold sentence only counts separable accounts; mixed accounts are named with the numbers behind the call.
  const sepA=HL.filter(x=>!x.mixed&&x.hold>0),mix=HL.filter(x=>x.mixed),t=HL.reduce((s,x)=>s+x.hold,0);
  S.push(`Recommended hold${c?' for '+c.id:''} totals ${inr(t)} across ${sepA.length} separable account${sepA.length===1?'':'s'}, to be escalated to compliance.`);
  if(mix.length)S.push(`${mix.length} account${mix.length>1?'s are':' is'} too mixed to separate and need account-level review instead of a precise hold: ${mix.map(x=>`${x.id} (${x.sep.reasons.map(r=>r.replace(/\.$/,'').replace(/^Rule ([ab]): /,'rule $1: ')).join('; ')})`).join('; ')}.`);
  return S;
}
