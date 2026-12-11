import { describe, expect, it } from 'vitest';
import accounts from '../sample_data/accounts.json';
import transactions from '../sample_data/transactions.json';
import findings from '../sample_data/detection_results.json';
import notices from '../sample_data/bank_notices.json';
import { getAccountOnlyData } from '../src/utils/accountFilter.js';

describe('Click-to-Inspect Account-Only Filter', () => {
  it('returns strictly only records associated with the clicked accountId', () => {
    const data = getAccountOnlyData({
      accountId: 'ACC-1003',
      accounts,
      transactions,
      findings,
      notices,
      auditLog: [
        { eventId: 'AUD-0001', actor: 'CUST-ACC-1003', action: 'TRANSFER_SUBMITTED', targetId: 'TX-0007', timestamp: '2026-12-10T09:33:00Z' },
        { eventId: 'AUD-0002', actor: 'CUST-ACC-1001', action: 'TRANSFER_SUBMITTED', targetId: 'TX-0001', timestamp: '2026-12-10T09:05:00Z' }
      ]
    });

    expect(data.account.accountId).toBe('ACC-1003');
    expect(data.transactions.every((t) => t.from === 'ACC-1003' || t.to === 'ACC-1003')).toBe(true);
    expect(data.transactions.map((t) => t.txId)).toEqual(['TX-0007', 'TX-0006']);
    expect(
      data.findings.every((f) => f.accountId === 'ACC-1003' || f.relatedAccountIds.includes('ACC-1003'))
    ).toBe(true);
    expect(data.notices.every((n) => n.toAccount === 'ACC-1003' || n.txIds.some((id) => ['TX-0006', 'TX-0007'].includes(id)))).toBe(true);
    expect(data.auditLog.map((e) => e.eventId)).toEqual(['AUD-0001']);
  });
});
