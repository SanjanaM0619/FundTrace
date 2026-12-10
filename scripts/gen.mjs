import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY = Date.UTC(2026, 10, 20); // "incident day" = 2026-11-20
const D = 864e5;
const at = (d, h, m = 0) => new Date(DAY + d * D + (h * 60 + m) * 6e4).toISOString();

const BRANCHES = ['Mysuru Main', 'Bantwal', 'Mangaluru Central', 'Hosanagara', 'Shivamogga'];
const BANKS = ['Canara Bank', 'State Bank', 'HDFC Bank', 'ICICI Bank'];
const FIRST_NAMES = [
  'Ravi', 'Anita', 'Suresh', 'Meena', 'Kiran', 'Pooja', 'Mahesh', 'Divya',
  'Arun', 'Latha', 'Vinay', 'Deepa', 'Harish', 'Sunita', 'Girish', 'Rekha',
  'Prakash', 'Nandini', 'Sandeep', 'Kavya', 'Mohan', 'Lakshmi', 'Ramesh', 'Sneha',
  'Vikram', 'Asha', 'Nitin', 'Shruti', 'Manoj', 'Bhavya', 'Chetan', 'Swati',
];
const LAST_NAMES = [
  'Kumar', 'Rao', 'Shetty', 'Nair', 'Hegde', 'Bhat', 'Gowda', 'Prabhu',
  'Kamath', 'Poojary', 'Naik', 'Shenoy', 'Rai', 'Acharya', 'Kini', 'Pai',
  'Bhandary', 'Hebbar', 'Das', 'Iyer', 'Kulkarni', 'Desai', 'Joshi', 'Patil',
];

const BASELINE_BANKS = {
  A02: 'State Bank', A03: 'State Bank', A07: 'State Bank', A11: 'State Bank', A13: 'State Bank', A28: 'State Bank',
  A04: 'HDFC Bank', A08: 'HDFC Bank', A14: 'HDFC Bank', A26: 'HDFC Bank',
  A09: 'ICICI Bank', A10: 'ICICI Bank', A27: 'ICICI Bank',
};

const BASELINE_LABELS = {
  A01: { isFraud: true, pattern: 'cycle', role: 'cycle_origin' },
  A02: { isFraud: true, pattern: 'cycle', role: 'cycle_mule' },
  A03: { isFraud: true, pattern: 'cycle', role: 'cycle_mule' },
  A04: { isFraud: true, pattern: 'cycle', role: 'cycle_mule' },
  A05: { isFraud: true, pattern: 'structuring', role: 'structurer' },
  A07: { isFraud: true, pattern: 'structuring', role: 'structuring_mule' },
  A08: { isFraud: true, pattern: 'structuring', role: 'structuring_mule' },
  A09: { isFraud: true, pattern: 'structuring', role: 'structuring_mule' },
  A10: { isFraud: true, pattern: 'structuring', role: 'structuring_mule' },
  A11: { isFraud: true, pattern: 'dormant_spike', role: 'dormant_mule' },
  A13: { isFraud: true, pattern: 'dormant_spike', role: 'dormant_destination' },
  A14: { isFraud: true, pattern: 'kyc_mismatch', role: 'kyc_recipient' },
};

function makeRng(seed) {
  let s = seed >>> 0;
  const r = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const ri = (a, b) => Math.floor(a + r() * (b - a + 1));
  const pick = arr => arr[ri(0, arr.length - 1)];
  return { r, ri, pick };
}

function generateBaseline() {
  const { ri, pick } = makeRng(42);
  const id = n => 'A' + String(n).padStart(2, '0');
  const names = [
    'Ravi Kumar', 'Anita Rao', 'Suresh Shetty', 'Meena Nair', 'Kiran Hegde', 'Pooja Bhat',
    'Mahesh Gowda', 'Divya Prabhu', 'Arun Kamath', 'Latha Poojary', 'Vinay Naik', 'Deepa Shenoy',
    'Harish Rai', 'Sunita Acharya', 'Girish Kini', 'Rekha Pai', 'Prakash Shetty', 'Nandini Rao',
    'Infra Tech Pvt Ltd', 'Coastal Foods Ltd', 'Sahyadri Textiles', 'Sandeep Bhandary',
    'Kavya Hebbar', 'Mohan Das', 'Lakshmi Iyer', 'M. Landlord', 'Karnataka Utilities', 'City Mart',
  ];
  const bal = { 1: 650000, 2: 600000, 3: 700000, 4: 560000, 5: 65000, 6: 3200000, 7: 260000, 8: 240000, 9: 300000, 10: 230000, 11: 20000, 12: 2500000, 13: 640000, 14: 520000, 19: 9e6, 20: 9e6, 21: 9e6 };
  const inc = { 1: 4e5, 2: 4e5, 3: 4e5, 4: 4e5, 5: 4e5, 11: 3e5, 13: 25e4, 14: 30000, 15: 2e5, 16: 2e5, 17: 2e5, 18: 2e5, 19: 3e6, 20: 3e6, 21: 3e6, 26: 3e5, 27: 3e5, 28: 3e5 };
  const tx = [];
  const T = (f, t, a, ts, c) => tx.push({ from: f, to: t, amount: a, timestamp: ts, channel: c });

  const P = ['A06', 'A12', 'A22', 'A23', 'A24', 'A25'];
  P.forEach((p, i) => {
    T(pick(['A19', 'A20', 'A21']), p, ri(40, 85) * 1000, at(-19, 10, ri(0, 50)), 'NEFT');
    T(p, 'A26', ri(12, 25) * 1000, at(-15, ri(9, 18), ri(0, 59)), 'IMPS');
    for (let k = 0; k < 2; k++) T(p, 'A27', ri(8, 30) * 100, at(-ri(5, 25), ri(9, 18), ri(0, 59)), 'UPI');
    for (let k = 0; k < 8; k++) T(p, 'A28', ri(3, 40) * 100, at(-ri(1, 29), ri(8, 21), ri(0, 59)), 'UPI');
    if (i < P.length - 1) for (let k = 0; k < 3; k++) T(p, pick(P.slice(i + 1)), ri(5, 90) * 100, at(-ri(1, 29), ri(8, 21), ri(0, 59)), 'UPI');
  });
  for (let k = 0; k < 6; k++) T(pick(P), 'A28', ri(3, 40) * 100, at(0, ri(8, 21), ri(0, 59)), 'UPI');

  [[1, 2, 500000, 0], [2, 3, 495000, 7], [3, 4, 490000, 12], [4, 1, 485000, 19]]
    .forEach(([a, b, m, mm], i) => T(id(a), id(b), m, at(0, 9, mm), ['RTGS', 'IMPS', 'IMPS', 'NEFT'][i]));
  T('A06', 'A05', 900000, at(0, 10, 0), 'RTGS');
  for (let i = 0; i < 19; i++) T('A05', id(7 + i % 4), ri(45000, 47000), at(0, 10, 12 + i * 6), i % 2 ? 'IMPS' : 'UPI');
  T('A12', 'A11', 600000, at(0, 14, 0), 'RTGS');
  T('A11', 'A13', 595000, at(0, 14, 9), 'RTGS');
  [15, 16, 17, 18].forEach((n, i) => T(id(n), 'A14', 120000, at(-6 + i, 11, ri(0, 59)), 'NEFT'));
  T('A21', 'A07', 80000, at(0, 12, 40), 'NEFT');
  T('A07', 'A19', 60000, at(0, 12, 50), 'IMPS');
  T('A08', 'A27', 1800, at(0, 10, 50), 'UPI');
  T('A08', 'A28', 2200, at(0, 11, 20), 'UPI');
  T('A08', 'A27', 3400, at(0, 12, 10), 'UPI');
  T('A10', 'A19', 130000, at(0, 11, 50), 'NEFT');
  T('A20', 'A10', 100000, at(0, 12, 30), 'NEFT');

  tx.sort((a, b) => a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0)
    .forEach((x, i) => { x.id = 'T' + String(i + 1).padStart(3, '0'); });

  const accounts = names.map((name, i) => {
    const n = i + 1;
    const a = id(n);
    const mine = tx.filter(x => x.from === a || x.to === a);
    const last = mine.length ? mine[mine.length - 1].timestamp.slice(0, 10) : '2026-01-01';
    return {
      id: a,
      name,
      branch: pick(BRANCHES),
      declaredMonthlyIncome: inc[n] || 100000,
      balance: bal[n] ?? ri(40, 300) * 1000,
      lastActiveDate: n === 11 ? '2026-04-20' : last,
      status: n === 11 ? 'dormant' : 'active',
      bank: BASELINE_BANKS[a] || 'Canara Bank',
    };
  });

  const labelAccounts = Object.fromEntries(
    accounts.map(a => [a.id, BASELINE_LABELS[a.id] || { isFraud: false, pattern: 'normal', role: 'normal' }]),
  );

  return {
    data: { accounts, transactions: tx },
    labels: {
      seed: 42,
      size: 28,
      fraudRate: Object.values(labelAccounts).filter(x => x.isFraud).length / 28,
      note: 'Synthetic ground-truth labels for baseline dataset (seed 42, size 28).',
      accounts: labelAccounts,
    },
  };
}

function generateScaled({ seed = 1, size = 500, fraudRate = 0.06 }) {
  // Scramble seed via Murmur-style integer mix so adjacent seeds (1..8) produce distinct streams.
  const mixedSeed = (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) >>> 0) || 1;
  const { r, ri, pick } = makeRng(mixedSeed);
  const pad = Math.max(2, String(size).length);
  const id = n => 'A' + String(n).padStart(pad, '0');

  const ids = Array.from({ length: size }, (_, i) => id(i + 1));
  const empCount = Math.max(2, Math.round(size * 0.03));
  const sinkCount = Math.max(3, Math.round(size * 0.04));
  const targetFraud = fraudRate > 0 ? Math.max(6, Math.round(size * fraudRate)) : 0;

  const employers = ids.slice(0, empCount);
  const sinks = ids.slice(empCount, empCount + sinkCount);
  const remaining = ids.slice(empCount + sinkCount);

  // Shuffle remaining deterministically (Fisher-Yates)
  const pool = [...remaining];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = ri(0, i);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  const fraudPool = pool.slice(0, Math.min(targetFraud, pool.length));
  const normalPool = pool.slice(fraudPool.length);

  const meta = Object.fromEntries(ids.map((accId, idx) => [accId, {
    id: accId,
    name: idx < empCount
      ? `Enterprise ${idx + 1} Pvt Ltd`
      : idx < empCount + sinkCount
        ? pick(['Utilities Board', 'Metro Mart', 'City Rentals', 'Prime Merchants']) + ` ${idx - empCount + 1}`
        : `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`,
    branch: pick(BRANCHES),
    declaredMonthlyIncome: idx < empCount ? ri(30, 60) * 100000 : idx < empCount + sinkCount ? ri(15, 40) * 100000 : ri(8, 25) * 10000,
    openingBalance: idx < empCount ? ri(50, 120) * 100000 : ri(50, 450) * 1000,
    lastActiveDate: null,
    status: 'active',
    bank: idx < empCount
      ? 'Canara Bank'
      : idx < empCount + sinkCount
        ? pick(['State Bank', 'HDFC Bank', 'ICICI Bank', 'Canara Bank'])
        : (r() < 0.72 ? 'Canara Bank' : pick(['State Bank', 'HDFC Bank', 'ICICI Bank'])),
  }]));

  const labelAccounts = Object.fromEntries(ids.map(accId => [accId, { isFraud: false, pattern: 'normal', role: 'normal' }]));
  const tx = [];
  const T = (f, t, a, ts, c) => tx.push({ from: f, to: t, amount: Math.round(a), timestamp: ts, channel: c });

  // Normal background activity (strictly non-cyclic forward peer transfers, amounts < 40k, gaps >= 120m).
  const rentSinks = sinks.slice(0, Math.max(1, Math.floor(sinks.length / 3)));
  const billSinks = sinks.slice(rentSinks.length);
  normalPool.forEach((p, i) => {
    const inc = meta[p].declaredMonthlyIncome;
    const emp = pick(employers);
    let salary = Math.min(Math.round(inc * (0.45 + r() * 0.4)), 140000);
    // Avoid landing routine payroll inside the [40k, 50k) structuring band
    if (salary >= 40000 && salary < 50000) salary = salary < 45000 ? 38000 : 52000;
    T(emp, p, salary, at(-ri(16, 22), ri(9, 12), ri(0, 59)), 'NEFT');
    T(p, pick(rentSinks), Math.min(Math.round(salary * (0.18 + r() * 0.14)), 35000), at(-ri(10, 15), ri(9, 18), ri(0, 59)), 'IMPS');

    const billCount = ri(2, 4);
    for (let k = 0; k < billCount; k++) {
      T(p, pick(billSinks), ri(4, 38) * 100, at(-ri(1, 25), ri(8, 20), ri(0, 59)), 'UPI');
    }

    // Forward-only peer transfers (i -> j with j > i => DAG, zero cycles)
    if (i < normalPool.length - 1) {
      const peerCount = ri(1, 3);
      for (let k = 0; k < peerCount; k++) {
        const target = normalPool[ri(i + 1, normalPool.length - 1)];
        const amt = ri(5, 180) * 100; // <= 18,000, well below 40k structuring floor
        T(p, target, amt, at(-ri(1, 27), ri(8, 20), ri(0, 59)), 'UPI');
      }
    }

    // Add occasional busy normal traffic (multiple legitimate inflows < 2.2x income, low pass-through)
    if (r() < 0.08) {
      const bonus = Math.round(inc * (0.3 + r() * 0.4));
      T(pick(employers), p, bonus, at(-ri(2, 8), ri(10, 17), ri(0, 59)), 'NEFT');
    }
  });

  // Plant all 6 fraud pattern types cyclically across fraudPool.
  const PATTERNS = ['cycle', 'structuring', 'dormant_spike', 'kyc_mismatch', 'pass_through_mule', 'fast_hop'];
  let cursor = 0;
  let patIdx = 0;

  const take = n => {
    if (cursor + n > fraudPool.length) return null;
    const slice = fraudPool.slice(cursor, cursor + n);
    cursor += n;
    return slice;
  };

  while (cursor < fraudPool.length) {
    const rem = fraudPool.length - cursor;
    let pattern = PATTERNS[patIdx % PATTERNS.length];
    patIdx++;

    // Fit remaining accounts cleanly if fewer than pattern group size remain
    if (pattern === 'cycle' && rem < 3) pattern = rem >= 2 ? 'pass_through_mule' : 'kyc_mismatch';
    if (pattern === 'structuring' && rem < 4) pattern = rem >= 2 ? 'dormant_spike' : 'fast_hop';
    if ((pattern === 'dormant_spike' || pattern === 'pass_through_mule') && rem < 2) pattern = 'kyc_mismatch';

    const dayOffset = -ri(0, 5); // Recent incident window so all rules + 30d KYC align cleanly
    const baseHour = ri(8, 17);
    const assignMuleBank = accId => {
      meta[accId].bank = pick(['State Bank', 'HDFC Bank', 'ICICI Bank', 'Canara Bank']);
    };

    if (pattern === 'cycle') {
      const len = rem >= 4 && r() < 0.6 ? 4 : 3;
      const members = take(len);
      const startAmt = ri(250, 700) * 1000;
      let curAmt = startAmt;
      let minute = 0;
      for (let k = 0; k < members.length; k++) {
        const from = members[k];
        const to = members[(k + 1) % members.length];
        meta[from].declaredMonthlyIncome = ri(25, 50) * 10000;
        meta[from].openingBalance = Math.max(meta[from].openingBalance, startAmt + 100000);
        if (k > 0) assignMuleBank(from);
        const hopGap = ri(4, 18);
        T(from, to, curAmt, at(dayOffset, baseHour, minute), k === 0 ? 'RTGS' : pick(['IMPS', 'NEFT']));
        minute += hopGap;
        curAmt = Math.round(curAmt * (0.97 + r() * 0.02));
        labelAccounts[from] = { isFraud: true, pattern: 'cycle', role: k === 0 ? 'cycle_origin' : 'cycle_mule' };
      }
    } else if (pattern === 'structuring') {
      const group = take(4);
      const [structurer, ...mules] = group;
      meta[structurer].declaredMonthlyIncome = ri(30, 50) * 10000;
      assignMuleBank(structurer);
      mules.forEach(m => {
        meta[m].declaredMonthlyIncome = 100000;
        assignMuleBank(m);
      });
      const count = ri(6, 10);
      const amounts = Array.from({ length: count }, () => ri(42000, 48900));
      const totalOut = amounts.reduce((a, b) => a + b, 0);
      const srcAmt = totalOut + ri(20, 80) * 1000;
      const funder = pick(employers);
      T(funder, structurer, srcAmt, at(dayOffset, baseHour, 0), 'RTGS');
      amounts.forEach((amt, idx) => {
        const m = mules[idx % mules.length];
        T(structurer, m, amt, at(dayOffset, baseHour, 8 + idx * ri(6, 14)), idx % 2 ? 'IMPS' : 'UPI');
      });
      labelAccounts[structurer] = { isFraud: true, pattern: 'structuring', role: 'structurer' };
      mules.forEach(m => {
        labelAccounts[m] = { isFraud: true, pattern: 'structuring', role: 'structuring_mule' };
      });
    } else if (pattern === 'dormant_spike') {
      const [dormantAcc, destAcc] = take(2);
      meta[dormantAcc].status = 'dormant';
      meta[dormantAcc].lastActiveDate = `2026-0${ri(2, 4)}-${String(ri(10, 26)).padStart(2, '0')}`;
      meta[dormantAcc].declaredMonthlyIncome = ri(20, 40) * 10000;
      meta[destAcc].declaredMonthlyIncome = ri(20, 40) * 10000;
      assignMuleBank(dormantAcc);
      assignMuleBank(destAcc);
      const inAmt = ri(300, 750) * 1000;
      const outAmt = Math.round(inAmt * (0.94 + r() * 0.05));
      T(pick(normalPool), dormantAcc, inAmt, at(dayOffset, baseHour, 0), 'RTGS');
      T(dormantAcc, destAcc, outAmt, at(dayOffset, baseHour, ri(5, 22)), 'RTGS');
      labelAccounts[dormantAcc] = { isFraud: true, pattern: 'dormant_spike', role: 'dormant_mule' };
      labelAccounts[destAcc] = { isFraud: true, pattern: 'dormant_spike', role: 'dormant_destination' };
    } else if (pattern === 'kyc_mismatch') {
      const [kycAcc] = take(1);
      meta[kycAcc].declaredMonthlyIncome = ri(25, 50) * 1000;
      assignMuleBank(kycAcc);
      const splits = ri(4, 6);
      const each = ri(80, 160) * 1000;
      for (let k = 0; k < splits; k++) {
        T(pick(normalPool), kycAcc, each, at(dayOffset - (splits - k), ri(10, 17), ri(0, 59)), 'NEFT');
      }
      labelAccounts[kycAcc] = { isFraud: true, pattern: 'kyc_mismatch', role: 'kyc_recipient' };
    } else if (pattern === 'pass_through_mule') {
      const [m1, m2] = take(2);
      meta[m1].declaredMonthlyIncome = ri(20, 40) * 10000;
      meta[m2].declaredMonthlyIncome = ri(20, 40) * 10000;
      assignMuleBank(m1);
      assignMuleBank(m2);
      const inAmt = ri(250, 600) * 1000;
      const hop1 = Math.round(inAmt * (0.93 + r() * 0.05));
      const hop2 = Math.round(hop1 * (0.93 + r() * 0.05));
      T(pick(normalPool), m1, inAmt, at(dayOffset, baseHour, 0), 'RTGS');
      T(m1, m2, hop1, at(dayOffset, baseHour, ri(6, 20)), 'IMPS');
      T(m2, pick(sinks), hop2, at(dayOffset, baseHour, ri(26, 42)), 'IMPS');
      labelAccounts[m1] = { isFraud: true, pattern: 'pass_through_mule', role: 'mule_hop_1' };
      labelAccounts[m2] = { isFraud: true, pattern: 'pass_through_mule', role: 'mule_hop_2' };
    } else {
      // fast_hop
      const [relay] = take(1);
      meta[relay].declaredMonthlyIncome = ri(20, 40) * 10000;
      assignMuleBank(relay);
      const inAmt = ri(150, 400) * 1000;
      const outAmt = Math.round(inAmt * (0.80 + r() * 0.06));
      T(pick(normalPool), relay, inAmt, at(dayOffset, baseHour, 0), 'RTGS');
      T(relay, pick(sinks), outAmt, at(dayOffset, baseHour, ri(3, 20)), 'IMPS');
      labelAccounts[relay] = { isFraud: true, pattern: 'fast_hop', role: 'fast_hop_relay' };
    }
  }

  tx.sort((a, b) => a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0);
  const txPad = Math.max(3, String(tx.length).length);
  tx.forEach((x, i) => { x.id = 'T' + String(i + 1).padStart(txPad, '0'); });

  const net = Object.fromEntries(ids.map(a => [a, 0]));
  const lastTxDate = {};
  for (const x of tx) {
    net[x.from] -= x.amount;
    net[x.to] += x.amount;
    const d = x.timestamp.slice(0, 10);
    lastTxDate[x.from] = d;
    lastTxDate[x.to] = d;
  }

  const accounts = ids.map(accId => {
    const m = meta[accId];
    // Ensure non-negative closing balance while keeping opening balance >= 0 for non-sink accounts
    const bal = Math.max(20000, m.openingBalance + net[accId]);
    return {
      id: accId,
      name: m.name,
      branch: m.branch,
      declaredMonthlyIncome: m.declaredMonthlyIncome,
      balance: bal,
      lastActiveDate: m.status === 'dormant' ? m.lastActiveDate : (lastTxDate[accId] || '2026-11-20'),
      status: m.status,
      bank: m.bank,
    };
  });

  return {
    data: { accounts, transactions: tx },
    labels: {
      seed,
      size,
      fraudRate,
      note: `Synthetic ground-truth labels generated by scripts/gen.mjs (seed ${seed}, size ${size}).`,
      accounts: labelAccounts,
    },
  };
}

export function generateDataset({ seed = 42, size = 28, fraudRate = 0.06 } = {}) {
  if (seed === 42 && size === 28) {
    return generateBaseline();
  }
  return generateScaled({ seed, size, fraudRate });
}

function parseArgs(argv) {
  const opts = { seed: 42, size: 28, rate: 0.06, out: null, labels: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seed' && argv[i + 1] !== undefined) opts.seed = Number(argv[++i]);
    else if (a === '--size' && argv[i + 1] !== undefined) opts.size = Number(argv[++i]);
    else if (a === '--rate' && argv[i + 1] !== undefined) opts.rate = Number(argv[++i]);
    else if (a === '--out' && argv[i + 1] !== undefined) opts.out = argv[++i];
    else if (a === '--labels' && argv[i + 1] !== undefined) opts.labels = argv[++i];
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const { data, labels } = generateDataset({ seed: opts.seed, size: opts.size, fraudRate: opts.rate });
  const outPath = opts.out || `ml/data/seed-${opts.seed}.json`;
  const defaultLabels = outPath.includes('seed-')
    ? outPath.replace(/seed-([^/\\]+)\.json$/, 'labels-$1.json')
    : outPath.replace(/\.json$/i, '-labels.json');
  const finalLabelsPath = opts.labels || (defaultLabels === outPath ? outPath + '.labels.json' : defaultLabels);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.mkdirSync(path.dirname(finalLabelsPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(data, null, 1));
  fs.writeFileSync(finalLabelsPath, JSON.stringify(labels, null, 1));

  const fraudCount = Object.values(labels.accounts).filter(x => x.isFraud).length;
  console.log(`Generated ${data.accounts.length} accounts (${fraudCount} labeled fraud), ${data.transactions.length} transactions -> ${outPath} & ${finalLabelsPath}`);
}
