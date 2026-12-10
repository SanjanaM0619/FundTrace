// Hand-computed tests for the three added features. Run: npm test   (uses Node's built-in test runner, no extra packages)
// Every expected number below was worked out by hand and is repeated in the comments next to the assertions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {CONFIG,detect,ledgerFor,checkSeparable,remainingAt,stoppableAt,groupCases,computeHold,headlineTotals,reconcileHolds,inr} from '../src/detect.js';
import {stepIndexAt,minuteOf,passThroughAt} from '../src/replay.js';

const at=(h,m=0)=>`2026-11-20T${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:00.000Z`;   // incident-day clock time -> ISO string
const T=(id,from,to,amount,time)=>({id,from,to,amount,timestamp:time});
const ms=(h,m=0)=>new Date(at(h,m)).getTime();
const ledger=(acct,balance,txs,fraudIds)=>ledgerFor(acct,balance,txs.filter(x=>x.from===acct||x.to===acct),new Set(fraudIds));

// ---------------------------------------------------------------------------------------------------------------------------
// TEST 1: SEPARABLE account.  Account X, final balance 250.
//   10:00 fraud credit  +400   -> running 400   (opening balance = 250 - (400 - 100 - 50) = 0)
//   10:10 fraud debit   -100   -> running 300
//   10:20 non-fraud     - 50   -> running 250
//   fraud-linked = min(fraud inflow 400, balance 250) = 250
//   rule a: non-fraud txs after first fraud credit = 1  (limit 2)  -> not triggered
//   rule b: lowest running balance from the last fraud credit = 250; threshold = 0.8 x 250 = 200;  250 >= 200 -> not triggered
//   => Separable, hold = 250, legit untouched = 250 - 250 = 0
test('Feature 1: separable account',()=>{
  const txs=[T('t1','S','X',400,at(10)),T('t2','X','M',100,at(10,10)),T('t3','X','N',50,at(10,20))];
  const L=ledger('X',250,txs,['t1','t2']);
  assert.equal(L.opening,0);
  const r=checkSeparable(L,250);
  assert.equal(r.nonFraud,1);
  assert.equal(r.minBal,250);
  assert.equal(r.threshold,200);
  assert.equal(r.mixed,false);
});

// ---------------------------------------------------------------------------------------------------------------------------
// TEST 2: MIXED by RULE (a).  Account Y, final balance 500,000.
//   10:00 fraud credit +300,000  10:05 non-fraud -10,000  10:10 non-fraud +20,000  10:15 non-fraud -5,000
//   opening = 500,000 - (300,000 - 10,000 + 20,000 - 5,000) = 195,000; running: 495,000 -> 485,000 -> 505,000 -> 500,000
//   fraud-linked = min(300,000, 500,000) = 300,000
//   rule a: 3 non-fraud txs after the first fraud credit > limit 2  -> TRIGGERED
//   rule b: lowest running balance = 485,000; threshold = 0.8 x 300,000 = 240,000;  485,000 >= 240,000 -> not triggered
//   => MIXED (a only)
test('Feature 1: mixed by rule (a), too many non-fraud transactions interleaved',()=>{
  const txs=[T('t1','S','Y',300000,at(10)),T('t2','Y','P',10000,at(10,5)),T('t3','Q','Y',20000,at(10,10)),T('t4','Y','P',5000,at(10,15))];
  const L=ledger('Y',500000,txs,['t1']);
  assert.equal(L.opening,195000);
  const r=checkSeparable(L,300000);
  assert.equal(r.nonFraud,3);
  assert.equal(r.minBal,485000);
  assert.equal(r.threshold,240000);
  assert.deepEqual([r.a,r.b,r.mixed],[true,false,true]);
});

// ---------------------------------------------------------------------------------------------------------------------------
// TEST 3: MIXED by RULE (b).  Account Z, final balance 400,000.
//   10:00 fraud credit +300,000   10:30 non-fraud -250,000   11:00 non-fraud +200,000
//   opening = 400,000 - (300,000 - 250,000 + 200,000) = 150,000; running: 450,000 -> 200,000 -> 400,000
//   fraud-linked = min(300,000, 400,000) = 300,000
//   rule a: 2 non-fraud txs after the first fraud credit, limit is "more than 2"  -> not triggered
//   rule b: lowest running balance = 200,000; threshold = 0.8 x 300,000 = 240,000;  200,000 < 240,000 -> TRIGGERED
//   => MIXED (b only): the fraud money was largely dispersed, then fresh money arrived, so the 400,000 balance can't be split.
test('Feature 1: mixed by rule (b), fraud money largely dispersed',()=>{
  const txs=[T('t1','S','Z',300000,at(10)),T('t2','Z','P',250000,at(10,30)),T('t3','Q','Z',200000,at(11))];
  const L=ledger('Z',400000,txs,['t1']);
  assert.equal(L.opening,150000);
  const r=checkSeparable(L,300000);
  assert.equal(r.nonFraud,2);
  assert.equal(r.minBal,200000);
  assert.equal(r.threshold,240000);
  assert.deepEqual([r.a,r.b,r.mixed],[false,true,true]);
  assert.match(r.reasons[0],/^Rule b/);
});

// Why rule (b) starts at the LAST fraud credit by default: a mule that simply accumulates 3 fraud credits of 100 (balance 300) is separable.
//   running 100 -> 200 -> 300; fraud-linked 300; threshold 240.  From the LAST credit the minimum is 300 (>= 240) -> separable.
//   Literal "from the first credit" reading would take min = 100 (< 240) and wrongly call it mixed. Both are checked here.
test('Feature 1: rule (b) window, accumulating mule',()=>{
  const txs=[T('t1','S','M',100,at(10)),T('t2','S','M',100,at(10,10)),T('t3','S','M',100,at(10,20))];
  const L=ledger('M',300,txs,['t1','t2','t3']);
  assert.equal(checkSeparable(L,300).mixed,false);
  const lit=checkSeparable(L,300,{...CONFIG,MIXED_B_FROM:'firstFraudCredit'});
  assert.equal(lit.minBal,100);assert.equal(lit.mixed,true);
});

// ---------------------------------------------------------------------------------------------------------------------------
// TEST 4: ALERT-TO-CASE GROUPING (union-find) + risk score.
//   Transactions: t1 A>B, t2 B>C, t3 C>A (loop) | t4 C>D, t5 C>E (smurfing) | t6 F>G | t7 Y>Z
//   Flags: f0 Cycle {A,B,C; t1,t2,t3} | f1 Structuring {C; related D,E; t4,t5} | f2 Dormant {F; related G; t6} | f3 KYC {H; t6} | f4 KYC {Z; t7} | f5 Pass-through {A} (supporting)
//   f0 and f1 share account C            -> ONE case: accounts A,B,C,D,E
//   f2 and f3 share transaction t6       -> ONE case: accounts F,G,H
//   f4 alone                             -> its own case: accounts Y,Z
//   Hop minutes: t1=7, t2=5, t3=7, t5=90, others none.
//   CASE-01 (loop + smurfing): 30 (cycle) + 25 (structuring) + hop bonus. Fastest hop under 60 = 5 min -> round(10 x (60-5)/60) = round(9.17) = 9. Score 64.
//   CASE-02 (dormant + KYC):   20 + 15 = 35, no hop under 60 -> 35.
//   CASE-03 (KYC):             15.   Sorted by score -> CASE-01, CASE-02, CASE-03.
//   Fraud-linked (from the holds below): CASE-01 = 100+200+300+50+60 = 710; CASE-02 = 400+70+0 = 470; CASE-03 = 15.
test('Feature 3: flags that share accounts or transactions become one case, with risk scores',()=>{
  const tx=[T('t1','A','B',500,at(9)),T('t2','B','C',495,at(9,7)),T('t3','C','A',490,at(9,12)),T('t4','C','D',45,at(10)),T('t5','C','E',46,at(10,10)),T('t6','F','G',600,at(11)),T('t7','Y','Z',120,at(12))];
  const F=(id,rule,accounts,related,txIds)=>({id,rule,accounts,related,txIds,nums:{}});
  const flags=[F(0,'Cycle detection',['A','B','C'],[],['t1','t2','t3']),F(1,'Structuring (smurfing)',['C'],['D','E'],['t4','t5']),
    F(2,'Dormant spike',['F'],['G'],['t6']),F(3,'KYC mismatch',['H'],[],['t6']),F(4,'KYC mismatch',['Z'],[],['t7']),F(5,'Pass-through ratio',['A'],[],[])];
  const hop={t1:7,t2:5,t3:7,t4:null,t5:90,t6:null,t7:null};
  const fl={A:100,B:200,C:300,D:50,E:60,F:400,G:70,H:0,Z:15};
  const holds=Object.entries(fl).map(([id,fraudLinked])=>({id,fraudLinked}));
  const cs=groupCases({flags,tx,hop,holds});
  assert.equal(cs.length,3);
  assert.deepEqual(cs.map(c=>c.id),['CASE-01','CASE-02','CASE-03']);
  assert.deepEqual(cs[0].accounts,['A','B','C','D','E']);   assert.deepEqual(cs[0].flagIds,[0,1]);   assert.equal(cs[0].score,64);  assert.equal(cs[0].fraudLinked,710);
  assert.deepEqual(cs[1].accounts,['F','G','H']);           assert.deepEqual(cs[1].flagIds,[2,3]);   assert.equal(cs[1].score,35);  assert.equal(cs[1].fraudLinked,470);
  assert.deepEqual(cs[2].accounts,['Y','Z']);               assert.deepEqual(cs[2].flagIds,[4]);     assert.equal(cs[2].score,15);  assert.equal(cs[2].fraudLinked,15);
  assert.deepEqual(cs[0].supportIds,[5]);                   // pass-through flag on A is attached to CASE-01 as supporting evidence, not a case on its own
  assert.deepEqual(cs[0].breakdown.map(b=>b.pts),[30,25,9]);
});

// Score cap: one case holding all four flag types = 30+25+20+15 = 90, plus a hop of 0 minutes = +10 -> 100 (cap). Raising a weight can't pass 100.
test('Feature 3: risk score is capped at 100',()=>{
  const tx=[T('t1','X','Y',500,at(9)),T('t2','Y','X',500,at(9,0))];
  const F=(id,rule)=>({id,rule,accounts:['X'],related:[],txIds:['t1','t2'],nums:{}});
  const flags=[F(0,'Cycle detection'),F(1,'Structuring (smurfing)'),F(2,'Dormant spike'),F(3,'KYC mismatch')];
  const [c]=groupCases({flags,tx,hop:{t1:0,t2:0},holds:[]});
  assert.equal(c.rawScore,100);assert.equal(c.score,100);
  const [c2]=groupCases({flags,tx,hop:{t1:0,t2:0},holds:[]},{...CONFIG,WEIGHTS:{...CONFIG.WEIGHTS,cycle:60}});
  assert.equal(c2.rawScore,130);assert.equal(c2.score,100);
});

// ---------------------------------------------------------------------------------------------------------------------------
// TEST 5: STOPPABLE AMOUNT.  Case accounts P and Q (S and R are outside the case). Fraud-trail txs: t1, t2, t4.
//   10:00 t1 S>P 400 (fraud)   10:10 t2 P>Q 100 (fraud)   10:20 t3 Q>N 60 (NOT fraud)   10:22 t4 Q>R 30 (fraud, leaves the case)
//   Final balances: P = 300 (opening 0), Q = 10 (opening 0: +100 -60 -30).
//   T=10:05  P: in 400, out 0, balance 400 -> remaining 400.            Case stoppable 400, moved out 0,  pct 100%
//   T=10:15  P: in 400, out 100 -> 300, balance 300 -> remaining 300.   Q: in 100, out 0, balance 100 -> remaining 100.
//            Case stoppable 300+100 = 400, moved out 0, pct 100%
//   T=10:25  P: 300.  Q: in 100, out 30 -> net 70; balance 10 -> remaining = clamp(70, 0, 10) = 10; dispersed = 70 - 10 = 60 (the non-fraud 60 payment).
//            stoppable = 300+10 = 310; moved out = dispersed 60 + trail debit leaving the case 30 = 90; pct = 310/(310+90) = 77.5%.   (310 + 90 = 400 = all fraud money, conserved)
test('Feature 2: stoppable amount and already-moved-out at three scrubber times',()=>{
  const txs=[T('t1','S','P',400,at(10)),T('t2','P','Q',100,at(10,10)),T('t3','Q','N',60,at(10,20)),T('t4','Q','R',30,at(10,22))];
  const fraud=['t1','t2','t4'],led={P:ledger('P',300,txs,fraud),Q:ledger('Q',10,txs,fraud)};
  assert.equal(led.P.opening,0);assert.equal(led.Q.opening,0);
  const trail=txs.filter(x=>fraud.includes(x.id)),c={accounts:['P','Q'],txIds:fraud};
  const a=stoppableAt(led,trail,c,ms(10,5)),b=stoppableAt(led,trail,c,ms(10,15)),d=stoppableAt(led,trail,c,ms(10,25));
  assert.deepEqual([a.stoppable,a.movedOut,a.pct],[400,0,1]);
  assert.deepEqual([b.stoppable,b.movedOut,b.pct],[400,0,1]);
  assert.deepEqual([d.stoppable,d.movedOut,d.dispersed,d.leftTrail],[310,90,60,30]);
  assert.equal(d.pct,310/400);
  // single-account check of the clamp: Q at 10:25 -> fin 100, fout 30, balance 10 -> remaining 10
  const q=remainingAt(led.Q,ms(10,25));assert.deepEqual([q.fin,q.fout,q.balance,q.remaining],[100,30,10,10]);
});

// ---------------------------------------------------------------------------------------------------------------------------
// TEST 6: the generated data.json (planted accounts).  Hand-checked against the generator (scripts/gen.mjs, PLANT 5):
//   A08: 3 non-fraud txs after its first fraud credit      -> MIXED by rule (a)
//   A10: pays out 130,000 after its last fraud credit, then +100,000 top-up. Lowest balance 130,000 < 0.8 x 185,673 = 148,538.4 -> MIXED by rule (b)
//   A07, A09, A05, A11, A01-A04, A13, A14                  -> SEPARABLE
//   Cases: CASE-01 = smurfing + KYC on A07 (shared account A07) score 25+15+9 = 49; CASE-02 cycle 39; CASE-03 dormant 29; CASE-04 KYC 15.
test('data.json: planted mixed / separable accounts and the four cases',()=>{
  const data=JSON.parse(fs.readFileSync(new URL('../src/data/data.json',import.meta.url)));
  assert.equal(data.accounts.length,28);
  const R=detect(data),h=Object.fromEntries(R.holds.map(x=>[x.id,x]));
  assert.deepEqual(R.holds.filter(x=>x.mixed).map(x=>x.id).sort(),['A08','A10']);
  assert.deepEqual([h.A08.sep.a,h.A08.sep.b,h.A08.sep.nonFraud],[true,false,3]);
  assert.deepEqual([h.A10.sep.a,h.A10.sep.b,h.A10.sep.minBal],[false,true,130000]);
  assert.equal(Math.round(h.A10.sep.threshold),148538);
  assert.equal(h.A10.hold,0);assert.equal(h.A10.legit,null);
  ['A01','A02','A03','A04','A05','A07','A09','A11','A13','A14'].forEach(id=>assert.equal(h[id].mixed,false,id));
  assert.equal(h.A09.hold,229664);assert.equal(h.A09.legit,300000-229664);          // separable: hold = fraud-linked, legit = balance - hold
  assert.ok(Object.values(R.ledger).filter((_,i)=>data.accounts[i].id!=='A26').every(l=>l.opening>=0)); // derived opening balances are sane (A26 is a pre-existing sink with a small stored balance)
  const cs=groupCases(R);
  assert.deepEqual(cs.map(c=>c.score),[49,39,29,15]);
  assert.deepEqual(cs[0].flags.map(f=>f.rule),['Structuring (smurfing)','KYC mismatch']);
  assert.equal(R.holds.filter(x=>x.hold>0).reduce((s,x)=>s+x.hold,0),3619664);       // total recommended hold, separable accounts only
  // stoppable at the end of the day: CASE-01 928,565 (moved out 51,435), CASE-03 600,000, CASE-04 480,000, CASE-02 15,000
  const day=Date.UTC(2026,10,20)+1440*6e4,s=Object.fromEntries(cs.map(c=>[c.id,stoppableAt(R.ledger,R.trail,c,day)]));
  assert.deepEqual([s['CASE-01'].stoppable,s['CASE-01'].movedOut],[928565,51435]);
  assert.deepEqual([s['CASE-02'].stoppable,s['CASE-03'].stoppable,s['CASE-04'].stoppable],[15000,600000,480000]);
});


// =============================================================================================================================
// HOLD MATH TESTS (ITEM 3). These call computeHold(ledger, trailInbound, balance): hold, legit untouched and the cap at balance.
// Rule recap: fraudLinked = min(trail inbound, balance). Separable => hold = fraudLinked, legit = balance - hold. Mixed => hold 0, legit null.
// Every number below was worked out by hand BEFORE running the code.
// =============================================================================================================================
const holdOf=(acct,balance,txs,fraudIds)=>{
  const L=ledger(acct,balance,txs,fraudIds);
  const trailIn=txs.filter(x=>x.to===acct&&fraudIds.includes(x.id)).reduce((s,x)=>s+x.amount,0);   // fraud-trail inbound only
  return{L,h:computeHold(L,trailIn,balance)};
};

// H1: SEPARABLE account S1, final balance 1,000.
//   10:00 t1 fraud credit +300 | 10:30 t2 non-fraud debit -100
//   opening = 1,000 - (300 - 100) = 800;  running: 1,100 -> 1,000
//   trail inbound = 300;  fraud-linked = min(300, 1,000) = 300
//   rule a: non-fraud txs after the first fraud credit = 1  (limit 2)            -> no
//   rule b: lowest running balance from the last fraud credit = 1,000; threshold = 0.8 x 300 = 240;  1,000 >= 240 -> no
//   => separable.  hold = 300,  legit untouched = 1,000 - 300 = 700,  hold + legit = 1,000 = balance
test('Hold: separable account (hold = fraud-linked, legit = balance - hold)',()=>{
  const txs=[T('t1','S','S1',300,at(10)),T('t2','S1','P',100,at(10,30))];
  const{L,h}=holdOf('S1',1000,txs,['t1']);
  assert.equal(L.opening,800);
  assert.deepEqual([h.fraudLinked,h.mixed,h.hold,h.legit],[300,false,300,700]);
  assert.equal(h.hold+h.legit,h.balance);
});

// H2: MIXED by INTERLEAVING (rule a). Same account Y as TEST 2: balance 500,000, fraud credit +300,000 then three non-fraud txs.
//   trail inbound 300,000; fraud-linked = min(300,000, 500,000) = 300,000
//   rule a: 3 non-fraud txs after the first fraud credit > 2 -> MIXED.   Mixed => hold = 0 and legit = null (no precise split)
test('Hold: mixed by interleaving gets no hold and no legit figure',()=>{
  const txs=[T('t1','S','Y',300000,at(10)),T('t2','Y','P',10000,at(10,5)),T('t3','Q','Y',20000,at(10,10)),T('t4','Y','P',5000,at(10,15))];
  const{h}=holdOf('Y',500000,txs,['t1']);
  assert.deepEqual([h.fraudLinked,h.sep.a,h.sep.b,h.mixed,h.hold,h.legit],[300000,true,false,true,0,null]);
});

// H3: MIXED by LOW RUNNING BALANCE (rule b). Same account Z as TEST 3: balance 400,000, fraud credit +300,000, then -250,000 and +200,000.
//   running: 450,000 -> 200,000 -> 400,000;  fraud-linked = min(300,000, 400,000) = 300,000
//   rule a: 2 non-fraud txs (limit is "more than 2") -> no.   rule b: lowest = 200,000 < 0.8 x 300,000 = 240,000 -> MIXED
test('Hold: mixed by low running balance gets no hold and no legit figure',()=>{
  const txs=[T('t1','S','Z',300000,at(10)),T('t2','Z','P',250000,at(10,30)),T('t3','Q','Z',200000,at(11))];
  const{h}=holdOf('Z',400000,txs,['t1']);
  assert.deepEqual([h.fraudLinked,h.sep.a,h.sep.b,h.mixed,h.hold,h.legit],[300000,false,true,true,0,null]);
});

// H4: FRAUD-LINKED EXCEEDS BALANCE -> hold capped at balance. Account K, final balance 250,000.
//   10:00 t1 fraud credit +900,000 | 11:00 t2 non-fraud debit -650,000
//   opening = 250,000 - (900,000 - 650,000) = 0;  running: 900,000 -> 250,000
//   trail inbound = 900,000 > balance 250,000  =>  fraud-linked = min(900,000, 250,000) = 250,000  (CAPPED)
//   rule a: 1 non-fraud tx -> no.  rule b: lowest from the last fraud credit = 250,000; threshold = 0.8 x 250,000 = 200,000; 250,000 >= 200,000 -> no
//   => separable.  hold = 250,000 (= balance, never more),  legit = 250,000 - 250,000 = 0
test('Hold: fraud-linked above balance is capped at balance',()=>{
  const txs=[T('t1','S','K',900000,at(10)),T('t2','K','P',650000,at(11))];
  const{L,h}=holdOf('K',250000,txs,['t1']);
  assert.equal(L.opening,0);
  assert.equal(h.trailIn,900000);
  assert.deepEqual([h.fraudLinked,h.mixed,h.hold,h.legit],[250000,false,250000,0]);
  assert.ok(h.hold<=h.balance);
});

// E1 (edge): account with NO fraud credit. Balance 5,000; only non-fraud txs: +2,000 at 09:00, -1,000 at 09:30. trail inbound = 0.
//   fraud-linked = min(0, 5,000) = 0;  checkSeparable finds no fraud credit -> not mixed.  hold = 0, legit = 5,000 - 0 = 5,000.
test('Hold edge: account with no fraud credit has hold 0 and all balance untouched',()=>{
  const txs=[T('t1','Q','E',2000,at(9)),T('t2','E','P',1000,at(9,30))];
  const{h}=holdOf('E',5000,txs,[]);
  assert.deepEqual([h.trailIn,h.fraudLinked,h.mixed,h.hold,h.legit],[0,0,false,0,5000]);
});

// E2 (edge): TWO fraud credits into the same account W, final balance 600.
//   10:00 t1 fraud +300 | 10:30 t2 fraud +200.  opening = 600 - 500 = 100;  running: 400 -> 600
//   trail inbound = 300 + 200 = 500 (both counted);  fraud-linked = min(500, 600) = 500
//   rule a: 0 non-fraud txs -> no.  rule b (from the LAST fraud credit): lowest = 600; threshold = 0.8 x 500 = 400; 600 >= 400 -> no
//   => separable.  hold = 500,  legit = 600 - 500 = 100 (the opening 100 is the customer's own money),  hold + legit = 600
test('Hold edge: two fraud credits into one account are both counted',()=>{
  const txs=[T('t1','S','W',300,at(10)),T('t2','S','W',200,at(10,30))];
  const{L,h}=holdOf('W',600,txs,['t1','t2']);
  assert.equal(L.opening,100);
  assert.deepEqual([h.trailIn,h.fraudLinked,h.mixed,h.hold,h.legit],[500,500,false,500,100]);
  assert.equal(h.hold+h.legit,h.balance);
});

// ---- headline totals + reconciliation (ITEM 2) ----
// Three rows: H1 (sep: fl 300, hold 300, legit 700, bal 1,000), K (sep: fl 250,000, hold 250,000, legit 0, bal 250,000), Y (mixed, fl 300,000, hold 0, legit null).
//   fraud-linked total = 300 + 250,000 + 300,000 = 550,300;  hold total = 300 + 250,000 = 250,300;  legit total = 700 + 0 = 700
//   accounts needing review = 1;  separable balance = 1,000 + 250,000 = 251,000;  hold + legit = 250,300 + 700 = 251,000  (reconciles)
test('Headline totals: separable-only hold/legit, mixed counted for review, and reconciliation',()=>{
  const rows=[{id:'S1',fraudLinked:300,hold:300,legit:700,balance:1000,mixed:false},{id:'K',fraudLinked:250000,hold:250000,legit:0,balance:250000,mixed:false},
    {id:'Y',fraudLinked:300000,hold:0,legit:null,balance:500000,mixed:true}];
  assert.deepEqual(headlineTotals(rows),{fraudLinked:550300,hold:250300,legit:700,review:1,sepBalance:251000});
  assert.deepEqual(reconcileHolds(rows),[]);
  // a broken row (hold + legit = 999, balance 1,000) must be reported, per account and in total
  const bad=reconcileHolds([{...rows[0],legit:699}]);
  assert.equal(bad.length,2);assert.match(bad[0],/^S1: hold 300 \+ legit 699 = 999, but balance is 1000/);assert.match(bad[1],/^TOTAL/);
});

test('data.json: every separable account reconciles (hold + legit = balance), also per case',()=>{
  const data=JSON.parse(fs.readFileSync(new URL('../src/data/data.json',import.meta.url)));
  const R=detect(data);
  assert.deepEqual(reconcileHolds(R.holds),[]);
  const cs=groupCases(R);
  cs.forEach(c=>assert.deepEqual(reconcileHolds(R.holds.filter(h=>c.accounts.includes(h.id))),[],c.id));
  // all-case totals must equal the sum of the per-case totals (cases do not share accounts and every flagged account is in a case)
  const all=headlineTotals(R.holds),parts=cs.map(c=>headlineTotals(R.holds.filter(h=>c.accounts.includes(h.id))));
  ['fraudLinked','hold','legit','review'].forEach(k=>assert.equal(parts.reduce((s,p)=>s+p[k],0),all[k],k));
  assert.equal(all.hold,3619664);assert.equal(all.review,2);
});

// ---- rupee format (ITEM 2): lakh / crore grouping ----
test('inr: Indian lakh grouping',()=>{
  assert.equal(inr(950000),'Rs 9,50,000');assert.equal(inr(0),'Rs 0');assert.equal(inr(999),'Rs 999');assert.equal(inr(1000),'Rs 1,000');
  assert.equal(inr(100000),'Rs 1,00,000');assert.equal(inr(12345678),'Rs 1,23,45,678');assert.equal(inr(-150000),'-Rs 1,50,000');
});

// ---- replay helpers (ITEM 4): the step panel is derived from the scrubber time ----
// Steps at 10:00, 10:10, 10:10:30 (same minute as the one before), 11:00.  Day starts 00:00.
//   T=09:59 -> no step yet (-1);  T=10:00 -> 0;  T=10:05 -> 0;  T=10:10 -> 1 (10:10:30 is later than 10:10:00);  T=10:11 -> 2;  T=23:00 -> 3
//   minuteOf rounds UP so the step is visible: 10:00 -> 600,  10:10 -> 610,  10:10:30 -> 611
test('Replay: stepIndexAt and minuteOf',()=>{
  const day=Date.UTC(2026,10,20),steps=[T('a','X','Y',1,at(10)),T('b','X','Y',1,at(10,10)),{...T('c','X','Y',1,at(10,10)),timestamp:'2026-11-20T10:10:30.000Z'},T('d','X','Y',1,at(11))];
  assert.deepEqual([ms(9,59),ms(10),ms(10,5),ms(10,10),ms(10,11),ms(23)].map(t=>stepIndexAt(steps,t)),[-1,0,0,1,2,3]);
  assert.deepEqual(steps.map(x=>minuteOf(x,day)),[600,610,611,660]);
});

// Running pass-through of account M: received 1,000 at 10:00, forwarded 300 at 10:10 and 400 at 10:20.
//   cutoff 10:05 -> received 1,000, sent 0   -> 0%
//   cutoff 10:15 -> sent 300 / 1,000 = 30%
//   cutoff 10:25 -> sent 700 / 1,000 = 70%.     An account that received nothing -> 0 (no divide by zero).
test('Replay: running pass-through follows the cutoff time',()=>{
  const txs=[T('a','S','M',1000,at(10)),T('b','M','P',300,at(10,10)),T('c','M','Q',400,at(10,20))];
  assert.deepEqual([ms(10,5),ms(10,15),ms(10,25)].map(t=>passThroughAt(txs,'M',t)),[0,30,70]);
  assert.equal(passThroughAt(txs,'S',ms(10,25)),0);
});
