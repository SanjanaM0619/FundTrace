/**
 * S4: Typology Labels & Masked IDs utilities.
 * Reuses existing rule names supplied by the detection engine.
 */

export const TYPOLOGY_CATALOG = {
  CYCLE_LOOP: {
    id: 'CYCLE_LOOP',
    label: 'Cycle Loop',
    shortDesc: 'Circular fund movement returning near origin',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/40'
  },
  STRUCTURING_SMURFING: {
    id: 'STRUCTURING_SMURFING',
    label: 'Structuring / Smurfing',
    shortDesc: 'Split tranches positioned below reporting thresholds',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/40'
  },
  DORMANT_SPIKE: {
    id: 'DORMANT_SPIKE',
    label: 'Dormant Spike',
    shortDesc: 'Sudden high-value activity on previously inactive account',
    badgeClass: 'bg-purple-500/15 text-purple-300 border-purple-500/40'
  },
  KYC_MISMATCH: {
    id: 'KYC_MISMATCH',
    label: 'KYC Mismatch',
    shortDesc: 'Activity inconsistent with verified KYC tier or status',
    badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/40'
  },
  PASS_THROUGH_RATIO: {
    id: 'PASS_THROUGH_RATIO',
    label: 'Pass-Through Ratio',
    shortDesc: 'High proportion of inbound liquidity immediately forwarded',
    badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
  },
  HOP_SPEED: {
    id: 'HOP_SPEED',
    label: 'Hop Speed',
    shortDesc: 'Rapid multi-institution relay velocity',
    badgeClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/40'
  }
};

const ALIAS_MAP = {
  cycle_loop: 'CYCLE_LOOP',
  'cycle loop': 'CYCLE_LOOP',
  'cycle detection': 'CYCLE_LOOP',
  structuring: 'STRUCTURING_SMURFING',
  smurfing: 'STRUCTURING_SMURFING',
  'structuring (smurfing)': 'STRUCTURING_SMURFING',
  'structuring / smurfing': 'STRUCTURING_SMURFING',
  structuring_smurfing: 'STRUCTURING_SMURFING',
  dormant_spike: 'DORMANT_SPIKE',
  'dormant spike': 'DORMANT_SPIKE',
  kyc_mismatch: 'KYC_MISMATCH',
  'kyc mismatch': 'KYC_MISMATCH',
  pass_through_ratio: 'PASS_THROUGH_RATIO',
  'pass-through ratio': 'PASS_THROUGH_RATIO',
  'pass through ratio': 'PASS_THROUGH_RATIO',
  hop_speed: 'HOP_SPEED',
  'hop speed': 'HOP_SPEED'
};

export function resolveTypology(ruleName) {
  if (!ruleName) {
    return {
      id: 'UNKNOWN',
      label: 'Unspecified Rule',
      shortDesc: 'External detection reason',
      badgeClass: 'bg-slate-700/60 text-slate-300 border-slate-600'
    };
  }
  const direct = TYPOLOGY_CATALOG[ruleName];
  if (direct) return direct;
  const normalized = ALIAS_MAP[String(ruleName).trim().toLowerCase()];
  if (normalized && TYPOLOGY_CATALOG[normalized]) {
    return TYPOLOGY_CATALOG[normalized];
  }
  return {
    id: String(ruleName),
    label: String(ruleName),
    shortDesc: 'External detection engine rule',
    badgeClass: 'bg-slate-700/60 text-slate-200 border-slate-600'
  };
}

export function getTypologyLabel(ruleName) {
  return resolveTypology(ruleName).label;
}

/**
 * Masks account IDs consistently for display in investigator/inter-bank views.
 * Example: ACC-1002 -> ACC-**02, 12345678 -> ****5678
 */
export function maskAccountId(accountId) {
  if (!accountId || typeof accountId !== 'string') return '****';
  const trimmed = accountId.trim();
  if (trimmed.length <= 2) {
    return '*'.repeat(trimmed.length);
  }
  const dashIdx = trimmed.indexOf('-');
  if (dashIdx > 0 && dashIdx < trimmed.length - 2) {
    const prefix = trimmed.slice(0, dashIdx + 1);
    const suffix = trimmed.slice(dashIdx + 1);
    if (suffix.length <= 2) {
      return `${prefix}${'*'.repeat(suffix.length)}`;
    }
    return `${prefix}${'*'.repeat(suffix.length - 2)}${suffix.slice(-2)}`;
  }
  if (trimmed.length <= 4) {
    return `${'*'.repeat(trimmed.length - 2)}${trimmed.slice(-2)}`;
  }
  return `${'*'.repeat(trimmed.length - 4)}${trimmed.slice(-4)}`;
}

export function isPayDemoAccountId(accountId) {
  return typeof accountId === 'string' && accountId.trim().startsWith('PD-');
}

export function formatAccountDisplayLabel(accountId, account = null) {
  if (account?.externalUpi) {
    return String(account.externalUpi).trim();
  }
  if (!accountId || typeof accountId !== 'string') return '****';
  const trimmed = accountId.trim();
  if (trimmed.startsWith('PD-') && trimmed.length > 3) {
    return trimmed.slice(3);
  }
  return maskAccountId(trimmed);
}

export function formatCurrency(amount) {
  const num = Number(amount || 0);
  const hasFraction = Math.abs(num % 1) > 1e-6;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: hasFraction ? 2 : 0
  }).format(num);
}
