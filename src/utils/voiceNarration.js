/**
 * Web Speech API helper for FundTrace Officer Console step & tank narration.
 * Uses strictly the selected account's real transaction/hold data with safe
 * fallback when SpeechSynthesis is unavailable (e.g., headless/test environments).
 */

import { formatAccountDisplayLabel } from './typology.js';

let activeUtterance = null;

export function isSpeechSupported() {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

export function formatChannelForSpeech(channel) {
  switch (String(channel || '').toUpperCase()) {
    case 'UPI':
      return 'U P I';
    case 'IMPS':
      return 'I M P S';
    case 'NEFT':
      return 'N E F T';
    case 'RTGS':
      return 'R T G S';
    default:
      return String(channel || 'bank transfer');
  }
}

export function formatTransferNarration(tx, accounts = [], stepNumber = null) {
  if (!tx) return '';
  const map = new Map(accounts.map((a) => [a.accountId ?? a.id, a]));
  const fromId = tx.from_id ?? tx.from;
  const toId = tx.to_id ?? tx.to;
  const fromAcc = map.get(fromId);
  const toAcc = map.get(toId);
  const fromName = fromAcc?.holderName || fromAcc?.name || formatAccountDisplayLabel(fromId, fromAcc);
  const toName = toAcc?.holderName || toAcc?.name || formatAccountDisplayLabel(toId, toAcc);
  const amountText = `${Number(tx.amount || 0).toLocaleString('en-IN')} rupees`;
  const railText = formatChannelForSpeech(tx.channel);
  const prefix = stepNumber != null ? `Step ${stepNumber}: ` : '';
  return `${prefix}${fromName} sends ${amountText} to ${toName} through ${railText}.`;
}

export function buildTankNarration({ accountLabel, holdSummary, balanceUnavailable = false }) {
  if (!holdSummary) return '';
  const fmt = (n) => `${Math.round(Number(n || 0)).toLocaleString('en-IN')} rupees`;
  if (balanceUnavailable) {
    return `${accountLabel}: Balance history is unavailable from PayDemo. Calculated disputed range is ${fmt(
      holdSummary.provable
    )} provable up to ${fmt(holdSummary.hold)} recommended hold.`;
  }
  return `${accountLabel}: Current equity ${fmt(
    Math.max(0, Number(holdSummary.balance || 0))
  )}. Provable hold ${fmt(holdSummary.provable)}, contested ${fmt(
    holdSummary.contested
  )}, recommended hold ${fmt(holdSummary.hold)}, and ${fmt(holdSummary.free)} free to customer.`;
}

export function stopSpeaking() {
  activeUtterance = null;
  if (!isSpeechSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore speech synthesis errors
  }
}

export function speakText(text, { enabled = true, rate = 0.98 } = {}) {
  const clean = String(text || '').trim();
  if (!clean || !enabled || !isSpeechSupported()) {
    return Promise.resolve({ spoke: false });
  }

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (spoke = true) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      activeUtterance = null;
      resolve({ spoke });
    };

    timer = setTimeout(() => finish(true), 12000);
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(clean);
      activeUtterance = utterance;
      utterance.lang = 'en-IN';
      utterance.rate = rate;
      utterance.onend = () => finish(true);
      utterance.onerror = () => finish(false);
      window.speechSynthesis.speak(utterance);
    } catch {
      finish(false);
    }
  });
}
