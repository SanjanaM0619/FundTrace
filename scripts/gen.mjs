import fs from 'fs';
let s=42;const r=()=>(s=(s*1664525+1013904223)%4294967296)/4294967296;
const ri=(a,b)=>Math.floor(a+r()*(b-a+1)),pick=a=>a[ri(0,a.length-1)];
const DAY=Date.UTC(2026,10,20),D=864e5;                       // "incident day" = 2026-11-20
const at=(d,h,m=0)=>new Date(DAY+d*D+(h*60+m)*6e4).toISOString();
const id=n=>'A'+String(n).padStart(2,'0');
const names=['Ravi Kumar','Anita Rao','Suresh Shetty','Meena Nair','Kiran Hegde','Pooja Bhat','Mahesh Gowda','Divya Prabhu','Arun Kamath','Latha Poojary','Vinay Naik','Deepa Shenoy','Harish Rai','Sunita Acharya','Girish Kini','Rekha Pai','Prakash Shetty','Nandini Rao','Infra Tech Pvt Ltd','Coastal Foods Ltd','Sahyadri Textiles','Sandeep Bhandary','Kavya Hebbar','Mohan Das','Lakshmi Iyer','M. Landlord','Karnataka Utilities','City Mart'];
const bal={1:650000,2:600000,3:700000,4:560000,5:65000,6:3200000,7:260000,8:240000,9:300000,10:230000,11:20000,12:2500000,13:640000,14:520000,19:9e6,20:9e6,21:9e6};
const inc={1:4e5,2:4e5,3:4e5,4:4e5,5:4e5,11:3e5,13:25e4,14:30000,15:2e5,16:2e5,17:2e5,18:2e5,19:3e6,20:3e6,21:3e6,26:3e5,27:3e5,28:3e5};
const tx=[];const T=(f,t,a,ts,c)=>tx.push({from:f,to:t,amount:a,timestamp:ts,channel:c});
// ---- normal activity: salary, rent, bills, shopping, small transfers (flows only "forward" => no cycles)
const P=['A06','A12','A22','A23','A24','A25'];
P.forEach((p,i)=>{
  T(pick(['A19','A20','A21']),p,ri(40,85)*1000,at(-19,10,ri(0,50)),'NEFT');
  T(p,'A26',ri(12,25)*1000,at(-15,ri(9,18),ri(0,59)),'IMPS');
  for(let k=0;k<2;k++)T(p,'A27',ri(8,30)*100,at(-ri(5,25),ri(9,18),ri(0,59)),'UPI');
  for(let k=0;k<8;k++)T(p,'A28',ri(3,40)*100,at(-ri(1,29),ri(8,21),ri(0,59)),'UPI');
  if(i<P.length-1)for(let k=0;k<3;k++)T(p,pick(P.slice(i+1)),ri(5,90)*100,at(-ri(1,29),ri(8,21),ri(0,59)),'UPI');
});
for(let k=0;k<6;k++)T(pick(P),'A28',ri(3,40)*100,at(0,ri(8,21),ri(0,59)),'UPI');
// ---- PLANT 1: round-trip loop A01>A02>A03>A04>A01
[[1,2,500000,0],[2,3,495000,7],[3,4,490000,12],[4,1,485000,19]].forEach(([a,b,m,mm],i)=>T(id(a),id(b),m,at(0,9,mm),['RTGS','IMPS','IMPS','NEFT'][i]));
// ---- PLANT 2: smurfing: A06 sends 900k to A05, which splits into 19 sub-50k transfers to mules A07-A10
T('A06','A05',900000,at(0,10,0),'RTGS');
for(let i=0;i<19;i++)T('A05',id(7+i%4),ri(45000,47000),at(0,10,12+i*6),i%2?'IMPS':'UPI');
// ---- PLANT 3: dormant A11 (last active 2026-04-20) suddenly receives 600k and forwards 595k
T('A12','A11',600000,at(0,14,0),'RTGS');T('A11','A13',595000,at(0,14,9),'RTGS');
// ---- PLANT 4: KYC mismatch: A14 declares 30k/month but receives 4 x 120k
[15,16,17,18].forEach((n,i)=>T(id(n),'A14',120000,at(-6+i,11,ri(0,59)),'NEFT'));
// ---- PLANT 5 (added for "too mixed to separate" + case grouping). Hardcoded values only, so the seeded random stream above is untouched.
// Mules A07-A10 receive fraud credits from A05 (10:12 + 6 min x i, mule = A07 + i%4). Outcome under the default thresholds:
//  A07 SEPARABLE: 1 non-fraud payment (60k) after the first fraud credit, within the limit of 2 (the extra 80k credit below is pulled onto the trail by the KYC rule). Also makes
//      A07 trip KYC (30-day inflow > 3 x 100k declared), so the smurfing and KYC flags share account A07 and group into ONE case.
//  A08 MIXED by rule (a): 3 non-fraud payments (> limit of 2) after its first fraud credit at 10:18.
//  A10 MIXED by rule (b): after its last fraud credit (11:42) it pays out 130k, then gets a 100k top-up: the balance dips to
//      130,000, below 0.8 x fraud-linked 185,673 = 148,538. Only 2 non-fraud txs, so rule (a) stays quiet.
T('A21','A07',80000,at(0,12,40),'NEFT');T('A07','A19',60000,at(0,12,50),'IMPS');   // 60k payment keeps A07's derived opening balance >= 0 (stored balance is only 260k)
T('A08','A27',1800,at(0,10,50),'UPI');T('A08','A28',2200,at(0,11,20),'UPI');T('A08','A27',3400,at(0,12,10),'UPI');
T('A10','A19',130000,at(0,11,50),'NEFT');T('A20','A10',100000,at(0,12,30),'NEFT');
tx.sort((a,b)=>a.timestamp<b.timestamp?-1:a.timestamp>b.timestamp?1:(a.id||'')<(b.id||'')?-1:(a.id||'')>(b.id||'')?1:0).forEach((x,i)=>x.id='T'+String(i+1).padStart(3,'0'));
const accounts=names.map((name,i)=>{const n=i+1,a=id(n),mine=tx.filter(x=>x.from===a||x.to===a);
  const last=mine.length?mine[mine.length-1].timestamp.slice(0,10):'2026-01-01';
  return{id:a,name,branch:pick(['Mysuru Main','Bantwal','Mangaluru Central','Hosanagara','Shivamogga']),
    declaredMonthlyIncome:inc[n]||100000,balance:bal[n]??ri(40,300)*1000,
    lastActiveDate:n===11?'2026-04-20':last,status:n===11?'dormant':'active'}});
fs.writeFileSync('src/data/data.json',JSON.stringify({accounts,transactions:tx},null,1));
console.log(accounts.length+' accounts, '+tx.length+' transactions');
