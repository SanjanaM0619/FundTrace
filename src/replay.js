// Pure helpers for the money-trail replay (no React, so they can be unit-tested with plain node).
// The replay works in "minutes since 00:00 of the incident day"; the scrubber, the graph and the step panel all derive from that one number.
const ts=x=>new Date(x.timestamp).getTime();

export const HOP_MS=550;   // real time between two replay steps

// stepIndexAt: index of the LAST step whose timestamp is <= T (ms), or -1 if none yet. `steps` must be in time order.
// This is how the step panel (hop speed, pass-through) is tied to the scrubber time after a drag or a resume.
export const stepIndexAt=(steps,T)=>{let i=-1;for(let k=0;k<steps.length;k++){if(ts(steps[k])<=T)i=k;else break}return i};

// minuteOf: scrubber minute for a step. Rounded UP so the step's own transfer is already visible (graph shows transfers with ts <= scrubber time).
export const minuteOf=(step,dayStart)=>Math.ceil((ts(step)-dayStart)/6e4);

// passThroughAt: running pass-through % of one account = sent onward / received, over all transfers up to and including `cutoff` (ms).
export const passThroughAt=(transactions,id,cutoff)=>{
  const a=transactions.filter(x=>ts(x)<=cutoff),rc=a.filter(x=>x.to===id).reduce((s,x)=>s+x.amount,0),sn=a.filter(x=>x.from===id).reduce((s,x)=>s+x.amount,0);
  return rc?Math.round(sn/rc*100):0;
};
