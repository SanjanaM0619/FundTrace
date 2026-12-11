import {useEffect,useMemo,useRef,useState} from 'react';
import cytoscape from 'cytoscape';
import data from './data/data.json';
import scores from './data/scores.json';
import mlResults from '../ml/results.json';
import gymResults from '../ml/gym-results.json';
import {CONFIG,detect,groupCases,headlineTotals,inr,narrate,reconcileHolds,stoppableAt} from './detect.js';
import {HOP_MS,minuteOf,passThroughAt,stepIndexAt} from './replay.js';
import {runGym} from './gym.js';
import {counterfactuals} from './counterfactual.js';

const ts=x=>new Date(x.timestamp).getTime();
const clock=m=>m>=1440?'24:00':String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
const COL={high:'#fb7185',med:'#fbbf24',low:'#2dd4bf'};
// Card: className lets a card stretch (flex-1 min-h-0) so the graph can fill the left column.
const Card=({t,children,className=''})=><section className={'flex min-h-0 flex-col rounded-xl border border-[#25304f] bg-[#121a30] p-3 '+className}><h2 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">{t}</h2>{children}</section>;
const Btn=p=><button {...p} className="rounded-md bg-teal-400 text-slate-900 px-3 py-1.5 text-sm font-medium hover:bg-teal-300 disabled:opacity-40 disabled:hover:bg-teal-400"/>;
const TABS=[['summary','Summary'],['why','Why flagged'],['hold','Hold'],['story','Narrative'],['rank','Ranking'],['acct','Account'],['gym','Fraud Gym']];   // right-hand column of the one-screen case view

export default function App(){
  const R=useMemo(()=>detect(data),[]);                       // all results computed from data.json
  // FEATURE 3: alerts grouped into cases (union-find) and one template narrative per case.
  const cases=useMemo(()=>groupCases(R),[R]);
  const narr=useMemo(()=>cases.map(c=>({c,s:narrate(R,c)})),[R,cases]);
  const dayStart=useMemo(()=>{const d=new Date(Math.max(...data.transactions.map(ts)));return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())},[]);
  const [min,setMin]=useState(1440),[sel,setSel]=useState(null),[ri,setRi]=useState(-1);
  const [caseSel,setCaseSel]=useState(null);                      // FEATURE 3: selected case id (null = "All cases")
  const [tab,setTab]=useState('summary');                         // active tab of the right-hand column
  const [cfOpen,setCfOpen]=useState({});                          // Stage 4: expanded counterfactuals per flag id
  const [gymRun,setGymRun]=useState(()=>({type:'A',seed:101,variant:'before',res:runGym({type:'A',seed:101,variant:'before'})}));
  // REPLAY STATE. mode: 'idle' (no replay) | 'playing' | 'paused' | 'done' (reached the last step). `run` is bumped on every start/restart/reset/stop
  // so the timer effect below is always torn down and rebuilt, i.e. two timers can never run at once.
  const [mode,setMode]=useState('idle'),[run,setRun]=useState(0);
  const C=caseSel?cases.find(c=>c.id===caseSel):null;
  const inC=id=>!C||C.accounts.includes(id);
  // Replay steps = fraud-trail transfers on the incident day; with a case selected only that case's transfers (the rest are dimmed in the graph).
  const steps=useMemo(()=>R.trail.filter(x=>ts(x)>=dayStart&&(!C||C.txIds.includes(x.id))),[R,dayStart,C]);
  const tiles=[['High-risk accounts',Object.values(R.risk).filter(r=>r.level==='high').length],['Rules fired',R.flags.length],['Fraud-trail volume',inr(R.trail.reduce((a,x)=>a+x.amount,0))]];
  const T=dayStart+min*6e4;                                    // scrubber time in ms; moves during replay too
  // FEATURE 2: cases ranked by stoppable amount at the current scrubber time (recomputed live from the ledger).
  const ranking=useMemo(()=>cases.map(c=>({c,...stoppableAt(R.ledger,R.trail,c,T)})).sort((a,b)=>b.stoppable-a.stoppable||b.c.score-a.c.score),[cases,R,T]);

  // ITEM 2: HEADLINE STRIP. Everything is computed from detect() results for the rows in scope: all flagged accounts, or only the selected case's.
  const holdsShown=useMemo(()=>R.holds.filter(h=>!C||C.accounts.includes(h.id)),[R,C]);   // also feeds the hold table
  const totals=useMemo(()=>headlineTotals(holdsShown),[holdsShown]);
  const stoppable=C?(ranking.find(r=>r.c.id===C.id)?.stoppable??0):ranking.reduce((a,r)=>a+r.stoppable,0);
  const headline=[['Total fraud-linked amount',inr(totals.fraudLinked),'Sum over flagged accounts of min(fraud inflow on the trail, balance)'],
    ['Recommended hold (separable only)',inr(totals.hold),'Mixed accounts get no precise hold, so they are excluded'],
    ['Legit money untouched (separable only)',inr(totals.legit),'Balance minus hold, summed over separable accounts. Hold + legit untouched = balance for each of them'],
    ['Accounts needing account-level review',totals.review,'Too mixed to separate fraud money from legit money'],
    ['Total stoppable amount (at '+clock(min)+')',inr(stoppable),'Fraud money still sitting in accounts at the scrubber time']];
  // DEV-ONLY reconciliation: for separable accounts hold + legit must equal balance (per account and in total). Logs a console error if not; stripped from production builds.
  useEffect(()=>{if(!import.meta.env.DEV)return;const bad=reconcileHolds(holdsShown);
    if(bad.length)console.error('[Fund Trail] hold reconciliation FAILED ('+(C?C.id:'all cases')+'):\n'+bad.join('\n'))},[holdsShown,C]);

  const box=useRef(),cyRef=useRef();
  const visible=useMemo(()=>data.transactions.filter(x=>ts(x)<=dayStart+min*6e4),[min,dayStart]);
  // The step panel is derived from the replay state: shown only while a replay is active (playing / paused / done).
  const cur=mode!=='idle'&&ri>=0?steps[ri]:null;

  // STEP 3: graph (built once). Node colour = risk, edge width = amount. Labels = account id only (no overlaps).
  useEffect(()=>{
    const els=data.accounts.map(a=>({data:{id:a.id,c:COL[R.risk[a.id]?.level||'low'],sz:18+Math.min(R.risk[a.id]?.score||0,100)/4}}));
    const seen=new Set();
    data.transactions.forEach(x=>{const k=x.from+'>'+x.to;if(seen.has(k))return;seen.add(k);
      els.push({data:{id:k,source:x.from,target:x.to,w:0,cnt:0,lbl:''},classes:data.transactions.some(y=>y.from===x.from&&y.to===x.to&&R.trailIds.has(y.id))?'trail':''})});
    const cy=cyRef.current=cytoscape({container:box.current,elements:els,wheelSensitivity:.3,
      layout:{name:'cose',animate:false,nodeRepulsion:40000,idealEdgeLength:110,nodeOverlap:30,gravity:.5,numIter:2000,randomize:true},
      style:[
        {selector:'node',style:{label:'data(id)',color:'#e2e8f0','font-size':10,'text-valign':'bottom','text-margin-y':4,'background-color':'data(c)',width:'data(sz)',height:'data(sz)','border-width':1,'border-color':'#0f172a'}},
        {selector:'edge',style:{width:'mapData(w,0,900000,1,9)','line-color':'#3b4a75','target-arrow-color':'#3b4a75','target-arrow-shape':'triangle','curve-style':'bezier','arrow-scale':.8,opacity:.75}},
        {selector:'edge.trail',style:{'line-color':'#fb7185','target-arrow-color':'#fb7185'}},
        // ITEM 1: accounts of the selected case get a bright ring; everything outside the case is dimmed (not hidden).
        {selector:'node.cf-in',style:{'border-width':3,'border-color':'#22d3ee'}},
        {selector:'node.cf-dim',style:{opacity:.15,'text-opacity':.25}},
        {selector:'edge.cf-dim',style:{opacity:.08}},
        {selector:'edge.active',style:{'line-color':'#22d3ee','target-arrow-color':'#22d3ee',width:6,opacity:1,label:'data(lbl)','font-size':10,color:'#22d3ee','text-background-color':'#020617','text-background-opacity':1,'text-background-padding':2}},
        {selector:'edge[cnt = 0]',style:{display:'none'}},
        {selector:'node:selected',style:{'border-width':3,'border-color':'#fff'}}]});
    cy.on('tap','node',e=>{setSel(e.target.id());setTab('acct')});cy.on('tap',e=>{if(e.target===cy)setSel(null)});
    // keep the canvas sized to its (flex) container, e.g. when the window is resized
    const ro=typeof ResizeObserver!=='undefined'?new ResizeObserver(()=>cy.resize()):null;ro&&ro.observe(box.current);
    return()=>{ro&&ro.disconnect();cy.destroy()};
  },[R]);

  // Graph follows the timeline: edges show only transfers up to the scrubbed time; active replay edge highlighted.
  useEffect(()=>{const cy=cyRef.current;if(!cy)return;const agg={},cnt={};
    visible.forEach(x=>{const k=x.from+'>'+x.to;agg[k]=(agg[k]||0)+x.amount;cnt[k]=(cnt[k]||0)+1});
    cy.batch(()=>cy.edges().forEach(e=>{const k=e.id(),on=cur&&cur.from+'>'+cur.to===k;
      e.data({w:agg[k]||0,cnt:cnt[k]||0,lbl:on?inr(cur.amount):''});e.toggleClass('active',!!on)}));
  },[visible,cur]);

  // FEATURE 3 / ITEM 1: selecting a case rings its accounts and dims every other node/edge, then zooms to the case; "All cases" clears it and fits everything.
  useEffect(()=>{const cy=cyRef.current;if(!cy)return;
    cy.batch(()=>{cy.nodes().forEach(n=>{const inCase=!C||C.accounts.includes(n.id());n.toggleClass('cf-dim',!inCase);n.toggleClass('cf-in',!!C&&inCase)});
      cy.edges().forEach(e=>e.toggleClass('cf-dim',!!C&&!(C.accounts.includes(e.source().id())&&C.accounts.includes(e.target().id()))))});
    const focus=cy.nodes().filter(n=>!C||C.accounts.includes(n.id()));if(focus.length)cy.animate({fit:{eles:focus,padding:40}},{duration:250});
  },[C,R]);

  // ITEM 4: REPLAY. ONE setTimeout at a time. The effect re-runs (and its cleanup clears the previous timer) whenever mode, step index, run counter or
  // step list changes, and on unmount, so no duplicate timers can exist. Each tick moves the step index AND the scrubber together in one batch.
  useEffect(()=>{if(mode!=='playing')return;
    const id=setTimeout(()=>{const n=ri+1;if(n>=steps.length){setMode('done');return}setRi(n);setMin(minuteOf(steps[n],dayStart))},HOP_MS);
    return()=>clearTimeout(id)},[mode,ri,run,steps,dayStart]);
  const replay=()=>{setRun(r=>r+1);setMin(0);setRi(-1);setMode('playing')};        // start OR restart: stops any current run, back to 00:00
  const togglePause=()=>setMode(m=>m==='playing'?'paused':m==='paused'?'playing':m);   // resume continues from the step index = scrubber time (see scrub)
  const resetReplay=()=>{setRun(r=>r+1);setMode('idle');setRi(-1);setMin(0)};        // scrubber to 00:00, replay highlights cleared
  const stopReplay=()=>{setRun(r=>r+1);setMode('idle');setRi(-1)};                   // stop and clear highlights, scrubber stays where it is
  // Dragging the scrubber during a replay pauses it; the step index is re-derived from the new time so Resume continues from there.
  const scrub=v=>{const m=+v;setMin(m);if(mode!=='idle'){setMode('paused');setRi(stepIndexAt(steps,dayStart+m*6e4))}};
  const pickCase=id=>{if(mode!=='idle')stopReplay();setCaseSel(id);const c=id&&cases.find(x=>x.id===id);if(c&&sel&&!c.accounts.includes(sel))setSel(null)};   // switching case stops replay
  // Running pass-through is computed up to the displayed step's time; hop speed is that step's own value, so both always belong to the same step as the scrubber.
  const pt=cur?passThroughAt(data.transactions,cur.to,ts(cur)):null;
  const status={idle:'Idle',playing:'Playing',paused:'Paused',done:'Finished'}[mode];

  const acct=sel&&data.accounts.find(a=>a.id===sel);
  const myTx=sel?data.transactions.filter(x=>x.from===sel||x.to===sel).slice(-25).reverse():[];
  const whyAll=sel?(R.byAcc[sel]||[]):R.flags,why=C?whyAll.filter(f=>C.allFlagIds.includes(f.id)):whyAll;   // FEATURE 3: why-flagged follows the selected case
  const shown=C?narr.filter(n=>n.c.id===C.id):narr;                                                           // narrative follows the selected case
  const text='DRAFT FOR INVESTIGATOR REVIEW (synthetic data)\n\n'+shown.map(n=>n.c.id+' (risk '+n.c.score+'/100)\n'+n.s.join('\n')).join('\n\n');
  const download=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/plain'}));a.download=(C?C.id.toLowerCase()+'-':'case-')+'narrative.txt';a.click()};
  const goAcct=id=>{setSel(id);setTab('acct')};

  // ---------- right-hand tab contents ----------
  // SUMMARY: selected case -> risk score, score breakdown, flags, accounts. All cases -> the case list (click to select).
  const summary=C?<div className="space-y-3 text-sm">
      <div><div className="flex items-end justify-between"><b className="text-base">{C.id}</b><span className="text-2xl font-bold text-rose-300">{C.score}<span className="text-sm font-normal text-slate-400">/100 risk</span></span></div>
        <div className="mt-1 h-2 overflow-hidden rounded bg-[#0a0f1f]"><div className="h-full bg-rose-400" style={{width:C.score+'%'}}/></div></div>
      <div><div className="mb-1 text-xs uppercase tracking-wide text-slate-400">Flags</div><div className="flex flex-wrap gap-1 text-xs text-amber-300">{C.flags.map(f=><span key={f.id} className="rounded bg-[#1b2542] px-1.5 py-0.5">{f.rule}</span>)}{C.supportIds.length>0&&<span className="rounded bg-[#1b2542] px-1.5 py-0.5 text-slate-400">+{C.supportIds.length} supporting</span>}</div></div>
      <div><div className="mb-1 text-xs uppercase tracking-wide text-slate-400">Score breakdown</div>{C.breakdown.map(b=><div key={b.label} className="flex justify-between border-t border-[#25304f] py-0.5"><span>{b.label}</span><span>+{b.pts}</span></div>)}
        <div className="flex justify-between border-t border-[#25304f] pt-1"><span>Total (capped at 100)</span><b>{C.score}</b></div></div>
      <div><div className="mb-1 text-xs uppercase tracking-wide text-slate-400">{C.accounts.length} accounts (click for details)</div><div className="flex flex-wrap gap-1 text-xs">{C.accounts.map(id=><button key={id} onClick={()=>goAcct(id)} className="rounded bg-[#1b2542] px-1.5 py-0.5 hover:bg-[#25304f]">{id}</button>)}</div></div>
      <div className="text-xs text-slate-400">Fraud-linked <b className="text-teal-300">{inr(C.fraudLinked)}</b> · Score = min(100, {Object.entries(CONFIG.WEIGHTS).map(([k,v])=>k+' '+v).join(', ')}, plus up to {CONFIG.HOP_MAX_BONUS} for a hop under {CONFIG.HOP_FAST_MIN} min). Each flag type counts once per case.</div></div>
    :<div className="space-y-2 text-sm">
      <p className="text-xs text-slate-400">{cases.length} cases, sorted by risk score. Click one to focus the graph and every tab on it.</p>
      {cases.map(c=><div key={c.id} onClick={()=>pickCase(c.id)} className="cursor-pointer rounded-lg border border-[#25304f] bg-[#121a30] p-2 hover:bg-[#1b2542]/60">
        <div className="flex items-center justify-between"><b>{c.id}</b><span className="rounded-full bg-rose-500/20 px-2 py-0.5 text-xs font-semibold text-rose-300">Risk {c.score}/100</span></div>
        <div className="mt-1 flex flex-wrap gap-1 text-xs text-amber-300">{c.flags.map(f=><span key={f.id} className="rounded bg-[#1b2542] px-1.5 py-0.5">{f.rule}</span>)}</div>
        <div className="mt-1 text-xs text-slate-400">Score: {c.breakdown.map(b=>b.label+' +'+b.pts).join(' · ')}</div>
        <div className="text-xs text-slate-400">{c.accounts.length} accounts: {c.accounts.join(', ')}</div>
        <div className="text-xs text-slate-400">Fraud-linked <b className="text-teal-300">{inr(c.fraudLinked)}</b></div></div>)}
      <p className="text-xs text-slate-500">Flags are grouped by union-find: flags that share an account or a transaction become one case. Score = min(100, {Object.entries(CONFIG.WEIGHTS).map(([k,v])=>k+' '+v).join(', ')}, plus up to {CONFIG.HOP_MAX_BONUS} for a hop under {CONFIG.HOP_FAST_MIN} min). Each flag type counts once per case.</p></div>;

  const whyTab=<div className="space-y-2 text-sm">
      <div className="flex items-center justify-between text-xs text-slate-400"><span>{sel?'Why flagged: '+sel:'Why flagged ('+(C?C.id:'all rules')+')'}</span>{sel&&<button onClick={()=>setSel(null)} className="rounded bg-[#1b2542] px-2 py-0.5 hover:bg-[#25304f]">Clear account ✕</button>}</div>
      {why.length?why.map(f=>{
        const open=!!cfOpen[f.id],cfs=open?counterfactuals(f,data):[];
        return <div key={f.id} className="rounded-lg bg-[#1b2542] p-2">
          <div className="flex items-center justify-between gap-2"><div><b className="text-amber-300">{f.rule}</b> <span className="text-xs text-slate-400">{f.accounts.join(', ')}</span></div>
            <button onClick={()=>setCfOpen(p=>({...p,[f.id]:!p[f.id]}))} className="rounded border border-[#25304f] bg-[#121a30] px-2 py-0.5 text-[11px] text-teal-300 hover:bg-[#25304f]">{open?'Hide counterfactuals':'What-if?'}</button></div>
          <div>{f.why}</div>
          <div className="mt-1 flex flex-wrap gap-1 text-xs text-slate-400">{Object.entries(f.nums).map(([k,v])=><span key={k} className="rounded bg-[#121a30] px-1.5 py-0.5">{k}: {typeof v==='number'?v.toLocaleString('en-IN'):v}</span>)}</div>
          {open&&<div className="mt-2 space-y-1 border-t border-[#25304f] pt-1.5 text-xs">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Counterfactuals (single valid change)</div>
            {cfs.length?cfs.map((c,idx)=><div key={idx} className="rounded bg-[#121a30] p-1.5">
              <div className="flex items-center justify-between gap-2"><span className="text-slate-200">{c.change}</span>
                <span className={'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold '+(c.stillFires?'bg-amber-500/20 text-amber-300':'bg-emerald-500/20 text-emerald-300')}>{c.stillFires?'Still fires':'Alert turns OFF'}</span></div>
              <div className="mt-0.5 text-[11px] text-slate-400">{c.explanation}</div></div>)
              :<div className="text-slate-500">No valid single-input counterfactual generated for this rule.</div>}
          </div>}
        </div>;
      }):<p className="text-slate-500">No rules fired for this account.</p>}</div>;

  const holdTab=<div>
      <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-slate-500"><tr>{['Account','Trail inbound','Balance','Fraud-linked','Recommended hold','Status','Legit untouched'].map(h=><th key={h} className="py-1 pr-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>{holdsShown.map(h=><tr key={h.id} onClick={()=>setSel(h.id)} className={'cursor-pointer border-t border-[#25304f] align-top hover:bg-[#1b2542]/60 '+(sel===h.id?'bg-[#1b2542]':'')}>
          <td className="py-1 pr-2 whitespace-nowrap">{h.id}<div className="text-slate-500">{h.name}</div></td><td className="pr-2 whitespace-nowrap">{inr(h.trailIn)}</td><td className="pr-2 whitespace-nowrap">{inr(h.balance)}</td><td className="pr-2 whitespace-nowrap">{inr(h.fraudLinked)}</td>
          {/* FEATURE 1: mixed accounts get no precise hold, a status with the reason and the exact numbers, and "Not separable" */}
          <td className="pr-2 whitespace-nowrap font-semibold text-rose-300">{h.mixed?'—':inr(h.hold)}</td>
          <td className="pr-2">{h.mixed?<div className="text-amber-300"><b>Mixed: recommend account-level review</b>{h.sep.reasons.map((r,k)=><div key={k} className="font-normal text-amber-200/80">{r}</div>)}</div>:<span className="text-emerald-300">Separable</span>}</td>
          <td className={'whitespace-nowrap '+(h.mixed?'text-slate-400':'text-emerald-300')}>{h.mixed?'Not separable':inr(h.legit)}</td></tr>)}
          {!holdsShown.length&&<tr><td colSpan={7} className="py-2 text-slate-500">No flagged accounts in this case.</td></tr>}</tbody>
        {/* totals row = the same numbers as the headline strip (separable-only hold and legit) */}
        {holdsShown.length>0&&<tfoot><tr className="border-t border-[#25304f] font-semibold text-slate-200"><td className="py-1 pr-2">Total</td><td/><td/><td className="pr-2 whitespace-nowrap">{inr(totals.fraudLinked)}</td><td className="pr-2 whitespace-nowrap text-rose-300">{inr(totals.hold)}</td><td className="pr-2 font-normal text-slate-400">{totals.review} mixed</td><td className="whitespace-nowrap text-emerald-300">{inr(totals.legit)}</td></tr></tfoot>}</table></div>
      <p className="mt-2 text-xs text-slate-500">Fraud-linked = min(inbound on fraud trail, balance). Separable: hold = fraud-linked, legit untouched = balance − hold. Mixed: no precise hold.</p>
      <p className="mt-1 rounded bg-[#0a0f1f] p-2 text-xs text-slate-400"><b className="text-slate-300">Assumptions</b> · MIXED_INTERLEAVE_LIMIT = {CONFIG.MIXED_INTERLEAVE_LIMIT} (rule a: more than this many non-fraud transactions after the first fraud credit) · MIXED_RATIO = {CONFIG.MIXED_RATIO} (rule b: lowest running balance below this × fraud-linked, measured from the {CONFIG.MIXED_B_FROM==='firstFraudCredit'?'first':'last'} fraud credit) · data.json holds only the current balance, so the opening balance is derived as balance − net transactions.</p></div>;

  const storyTab=<div><div className="space-y-3 text-sm">{shown.map(n=><div key={n.c.id} className="space-y-1"><div className="text-xs font-semibold uppercase tracking-wide text-teal-300">{n.c.id} · risk {n.c.score}/100</div>{n.s.map((x,i)=><p key={i}>{x}</p>)}</div>)}</div>
      <div className="mt-3 flex gap-2"><Btn onClick={()=>navigator.clipboard.writeText(text)}>Copy</Btn><Btn onClick={download}>Download .txt</Btn></div>
      <p className="mt-2 text-xs text-slate-500">Draft for investigator review.</p></div>;

  // FEATURE 2: live ranking, driven by the scrubber / replay time
  const rankTab=<div><div className="mb-1 text-xs text-slate-400">Cases ranked by stoppable amount (at {clock(min)} UTC)</div>
      <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-slate-500"><tr>{['Rank','Case','Stoppable','Already moved out','% stoppable'].map(h=><th key={h} className="py-1 pr-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>{ranking.map((r,i)=><tr key={r.c.id} onClick={()=>pickCase(r.c.id)} className={'cursor-pointer border-t border-[#25304f] hover:bg-[#1b2542]/60 '+(C&&C.id===r.c.id?'bg-[#1b2542]':'')}>
          <td className="py-1 pr-2 text-slate-400">{i+1}</td><td className="pr-2">{r.c.id}</td><td className="pr-2 font-semibold text-teal-300 whitespace-nowrap">{inr(r.stoppable)}</td>
          <td className="pr-2 text-rose-300 whitespace-nowrap" title={'Left via trail debits to outside the case: '+inr(r.leftTrail)+' · dispersed (credited, not forwarded, no longer in the account): '+inr(r.dispersed)}>{inr(r.movedOut)}</td>
          <td>{r.pct==null?'—':Math.round(r.pct*100)+'%'}</td></tr>)}</tbody></table></div>
      <p className="mt-2 text-xs text-slate-500">Per account: remaining fraud money = clamp(fraud in − fraud out, 0, current balance), using fraud-trail credits/debits up to the scrubber time. Stoppable = sum over the case's accounts. Already moved out = fraud-trail debits leaving the case + fraud money that arrived, was not forwarded on the trail and is no longer in the account. % stoppable = stoppable ÷ (stoppable + already moved out). Move the scrubber or press Replay to watch it change.</p></div>;

  const mlVal=acct?scores[acct.id]:null;
  const acctTab=acct?<div className="text-sm"><b>{acct.id} · {acct.name}</b><div className="text-slate-400">{acct.bank||'Canara Bank'} · {acct.branch} · {acct.status} · last active {acct.lastActiveDate}</div>
      <div>Declared income {inr(acct.declaredMonthlyIncome)}/mo · Balance {inr(acct.balance)}</div>
      {mlVal!=null&&<div className="mt-2 rounded-lg border border-[#25304f] bg-[#1b2542] p-2 text-xs">
        <div className="flex items-center justify-between"><span className="font-semibold text-slate-200">Isolation Forest Anomaly Score</span><b className={mlVal>=0.6688?'text-rose-300':'text-teal-300'}>{mlVal.toFixed(4)} / 1.00</b></div>
        <div className="mt-1 h-1.5 overflow-hidden rounded bg-[#0a0f1f]"><div className="h-full bg-teal-400" style={{width:Math.round(mlVal*100)+'%'}}/></div>
        <div className="mt-1 text-[11px] text-slate-400">ML score as of initial data (synthetic, static snapshot — does not update live).</div>
      </div>}
      <div className="mt-2 text-xs">{myTx.map(x=><div key={x.id} className={'flex justify-between border-t border-[#25304f] py-0.5 '+(R.trailIds.has(x.id)?'text-rose-300':'')}><span>{x.timestamp.slice(5,16).replace('T',' ')}</span><span>{x.from===sel?'→ '+x.to:'← '+x.from}</span><span>{inr(x.amount)} {x.channel}</span></div>)}</div></div>
    :<p className="text-sm text-slate-500">Click any node in the graph (or a row in the hold table).</p>;

  const triggerGym=(type,seed,variant)=>setGymRun({type,seed,variant,res:runGym({type,seed,variant})});
  const gymTab=<div className="space-y-3 text-xs">
      <div className="rounded-lg border border-[#25304f] bg-[#1b2542] p-2.5">
        <div className="mb-1.5 flex items-center justify-between"><b className="text-sm text-teal-300">Live Fraud Gym Runner</b><span className="text-[11px] text-amber-300">Unseen seeds 101+ · synthetic</span></div>
        <div className="flex flex-wrap gap-1.5">
          {[['A',101,'before','A: Original (seed 101)'],['A',101,'after','A: Split Evasion (seed 101)'],['B',102,'before','B: Original (seed 102)'],['B',102,'after','B: Extra Hop Evasion (seed 102)']].map(([t,s,v,lbl])=>
            <button key={lbl} onClick={()=>triggerGym(t,s,v)} className={'rounded border px-2 py-1 '+(gymRun.type===t&&gymRun.seed===s&&gymRun.variant===v?'border-teal-400 bg-teal-400/20 text-teal-200':'border-[#25304f] bg-[#121a30] text-slate-300 hover:bg-[#25304f]')}>{lbl}</button>)}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <span className={'rounded px-2 py-0.5 font-semibold '+(gymRun.res.detectedByRules?'bg-emerald-500/20 text-emerald-300':'bg-rose-500/20 text-rose-300')}>Rules detected: {String(gymRun.res.detectedByRules)}</span>
          <span className={'rounded px-2 py-0.5 font-semibold '+(gymRun.res.detectedByModel?'bg-emerald-500/20 text-emerald-300':'bg-rose-500/20 text-rose-300')}>Model detected: {String(gymRun.res.detectedByModel)}</span>
        </div>
        <div className="mt-1.5 rounded bg-[#0a0f1f] p-2 font-mono text-[11px] text-slate-300">{gymRun.res.notes}</div>
      </div>

      <div>
        <div className="mb-1 font-semibold uppercase tracking-wide text-slate-400">Evasion Before / After (Seeds 101–106)</div>
        <div className="overflow-x-auto"><table className="w-full text-left"><thead className="text-slate-500"><tr>{['Scenario','Phase','Rules R/P (FP)','Model R/P (FP)'].map(h=><th key={h} className="py-1 pr-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>{gymResults.scenarios.flatMap(s=>[
            <tr key={s.scenario+'-b'} className="border-t border-[#25304f]"><td className="py-1 pr-2 font-medium text-slate-200">{s.scenario}</td><td className="pr-2 text-slate-400">Before</td><td className="pr-2">{s.before.rules.recall.toFixed(2)} / {s.before.rules.precision.toFixed(2)} ({s.before.rules.fp})</td><td>{s.before.model.recall.toFixed(2)} / {s.before.model.precision.toFixed(2)} ({s.before.model.fp})</td></tr>,
            <tr key={s.scenario+'-a'} className="border-t border-[#25304f]/60"><td className="py-1 pr-2 text-slate-400">↳ Delta</td><td className="pr-2 text-amber-300">After</td><td className="pr-2 text-amber-200">{s.after.rules.recall.toFixed(2)} / {s.after.rules.precision.toFixed(2)} ({s.after.rules.fp})</td><td className="text-amber-200">{s.after.model.recall.toFixed(2)} / {s.after.model.precision.toFixed(2)} ({s.after.model.fp})</td></tr>
          ])}</tbody></table></div>
      </div>

      <div>
        <div className="mb-1 font-semibold uppercase tracking-wide text-slate-400">Offline ML Benchmark (Held-out Seeds 6–8, N=1500)</div>
        <div className="overflow-x-auto"><table className="w-full text-left"><thead className="text-slate-500"><tr>{['Approach','PR-AUC','Recall@90','Prec@105'].map(h=><th key={h} className="py-1 pr-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>{[['Rules-only','rules_only'],['Model-only (IF)','model_only'],['Hybrid (0.85R+0.15ML)','hybrid']].map(([lbl,k])=>{const m=mlResults.eval_pooled_seeds_6_to_8[k];return <tr key={k} className="border-t border-[#25304f]"><td className="py-1 pr-2 font-medium text-slate-200">{lbl}</td><td className="pr-2 text-teal-300">{m.pr_auc.toFixed(4)}</td><td className="pr-2">{m.recall_at_k_pos.toFixed(4)}</td><td>{m.precision_at_capacity.toFixed(4)}</td></tr>})}</tbody></table></div>
        <p className="mt-1 text-[11px] text-slate-500">{mlResults.note} {scores._note}</p>
      </div>
    </div>;

  const tabBody={summary,why:whyTab,hold:holdTab,story:storyTab,rank:rankTab,acct:acctTab,gym:gymTab}[tab];

  // ITEM 1 layout: on lg screens the page is exactly one viewport tall (h-screen, no page scroll): header + headline strip on top, then
  // graph (left, large) with the scrubber under it, and the tabbed column on the right. Only the content INSIDE a tab scrolls if it is long.
  return <div className="flex flex-col bg-[#0a0f1f] p-3 text-slate-100 lg:h-screen lg:overflow-hidden">
    <div className="sticky top-0 z-20 -mx-3 -mt-3 bg-[#0a0f1f] px-3 pt-3 lg:static lg:m-0 lg:p-0">
      <header className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-lg font-bold">Fund Trail Investigator</h1>
        <span className="rounded-full bg-amber-500/20 px-3 py-0.5 text-xs font-semibold text-amber-300">Synthetic data</span>
        <span className="text-xs text-slate-500">{data.accounts.length} accounts · {data.transactions.length} transactions · {R.flags.length} flags · times in UTC</span>
        <span className="ml-auto flex flex-wrap gap-2 text-xs">{tiles.map(([l,v])=><span key={l} className="rounded-md border border-[#25304f] bg-[#121a30] px-2 py-0.5 text-slate-400">{l} <b className="text-teal-300">{v}</b></span>)}</span>
      </header>
      {/* ITEM 2: headline strip, always visible; scope = all cases or the selected case */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">{headline.map(([l,v,tip])=><div key={l} title={tip} className="rounded-xl border border-teal-400/40 bg-gradient-to-br from-[#121a30] to-[#16314a] px-3 py-2"><div className="text-[11px] leading-tight text-slate-300">{l}</div><div className="text-lg font-bold leading-tight text-teal-300">{v}</div></div>)}</div>
      <div className="mt-1 text-[11px] text-slate-500">Showing: <b className="text-slate-300">{C?C.id+' totals':'all-case totals'}</b></div>
    </div>
    <div className="mt-2 grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,38rem)]">
      <div className="flex min-h-0 flex-col gap-3">
        <Card t="Fund-flow graph (click a node)" className="h-[420px] lg:h-auto lg:flex-1">
          {/* case selector: All cases resets the view */}
          <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
            <button onClick={()=>pickCase(null)} className={'rounded-md border px-2.5 py-1 font-medium '+(!C?'border-teal-400 bg-teal-400/20 text-teal-200':'border-[#25304f] text-slate-300 hover:bg-[#1b2542]')}>All cases</button>
            {cases.map(c=><button key={c.id} onClick={()=>pickCase(c.id)} className={'rounded-md border px-2.5 py-1 '+(C&&C.id===c.id?'border-teal-400 bg-teal-400/20 text-teal-200':'border-[#25304f] text-slate-300 hover:bg-[#1b2542]')}>{c.id} <span className="text-rose-300">· {c.score}</span></button>)}
            <span className="ml-auto flex gap-3 text-slate-400">{[['high','High'],['med','Medium'],['low','Low']].map(([k,l])=><span key={k}><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full" style={{background:COL[k]}}/>{l}</span>)}<span>Red edges = fraud trail · width = amount</span></span>
          </div>
          <div ref={box} className="min-h-0 flex-1 rounded-lg bg-[#0a0f1f]"/>
        </Card>
        <Card t="Timeline scrubber & money-trail replay (incident day)">
          <div className="flex flex-wrap items-center gap-2"><span className="w-12 font-mono text-sm">{clock(min)}</span>
            <input type="range" min="0" max="1440" value={min} onChange={e=>scrub(e.target.value)} className="min-w-[8rem] flex-1 accent-teal-400"/>
            <Btn onClick={replay} disabled={!steps.length}>Replay Money Trail</Btn>
            <Btn onClick={togglePause} disabled={mode==='idle'||mode==='done'}>{mode==='paused'?'Resume':'Pause'}</Btn>
            <Btn onClick={resetReplay}>Reset</Btn>
            <button onClick={()=>{stopReplay();setMin(1440)}} title="Stop any replay and show the whole day" className="rounded-md border border-[#25304f] px-2.5 py-1.5 text-sm text-slate-300 hover:bg-[#1b2542]">Full day</button></div>
          <div className="mt-0.5 flex justify-between text-[11px] text-slate-500"><span>00:00</span><span>12:00</span><span>24:00</span></div>
          <div className="mt-1.5 min-h-[3rem] rounded-lg bg-[#1b2542] px-3 py-1.5 text-xs">
            {mode==='idle'?<span className="text-slate-400">Press Replay Money Trail to step through the {steps.length} fraud-trail transfers{C?' of '+C.id:''}. Drag the scrubber to pause and inspect any time.</span>
              :cur?<><b>{status} · Step {ri+1}/{steps.length}:</b> {cur.from} → {cur.to} · {inr(cur.amount)} · {cur.timestamp.slice(11,16)} · {cur.channel}<br/>
                Hop speed: <b>{R.hop[cur.id]!=null?R.hop[cur.id]+' min to next onward transfer':'no onward transfer'}</b> · Pass-through at {cur.to} so far: <b>{pt}%</b></>
              :<span><b>{status}</b> · {clock(min)} · no fraud-trail transfer yet at this time</span>}</div>
        </Card>
      </div>
      {/* right-hand column: Summary / Why flagged / Hold / Narrative (+ Ranking, Account) as tabs */}
      <section className="flex h-[560px] min-h-0 flex-col rounded-xl border border-[#25304f] bg-[#121a30] lg:h-auto">
        <div role="tablist" className="flex border-b border-[#25304f] text-xs">{TABS.map(([k,l])=><button key={k} role="tab" aria-selected={tab===k} onClick={()=>setTab(k)} className={'flex-1 px-2 py-2 font-medium '+(tab===k?'border-b-2 border-teal-400 text-teal-200':'text-slate-400 hover:text-slate-200')}>{k==='acct'&&sel?'Account '+sel:l}</button>)}</div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">{tabBody}</div>
      </section>
    </div>
  </div>;
}
