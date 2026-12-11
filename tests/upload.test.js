import { describe, expect, it } from 'vitest';
import accounts from '../sample_data/accounts.json';
import transactions from '../sample_data/transactions.json';
import liveDataset from '../src/data/data.json';
import { SAMPLE_CSV } from '../src/components/CsvUpload.jsx';
import { parseAndValidateTransactionCsv } from '../src/upload.js';

describe('CSV Upload Validation (S3)', () => {
  it('accepts valid CSV rows and rejects invalid amounts, unknown accounts, self-transfers, and duplicates', () => {
    const csv = [
      'txId,from,to,amount,channel,timestamp,note',
      'TX-0501,ACC-1001,ACC-1002,25000,IMPS,2026-12-10T10:30:00Z,Valid transfer',
      'TX-0001,ACC-1001,ACC-1002,1000,UPI,2026-12-10T10:31:00Z,Duplicate txId',
      'TX-0502,ACC-9999,ACC-1002,5000,NEFT,2026-12-10T10:32:00Z,Unknown sender',
      'TX-0503,ACC-1001,ACC-1001,5000,UPI,2026-12-10T10:33:00Z,Self transfer',
      'TX-0504,ACC-1001,ACC-1002,-100,CASH,invalid-date,Bad amount channel date'
    ].join('\n');

    const result = parseAndValidateTransactionCsv(csv, {
      accounts,
      existingTransactions: transactions
    });

    expect(result.headerErrors).toHaveLength(0);
    expect(result.validRows).toHaveLength(1);
    expect(result.validRows[0].txId).toBe('TX-0501');
    expect(result.rejectedRows).toHaveLength(4);
  });

  it('rejects CSV missing required columns', () => {
    const csv = 'txId,from,to\nTX-0501,ACC-1001,ACC-1002';
    const result = parseAndValidateTransactionCsv(csv, { accounts, existingTransactions: transactions });
    expect(result.headerErrors.length).toBeGreaterThan(0);
    expect(result.validRows).toHaveLength(0);
  });

  it('validates Sample CSV preset cleanly against live A01-A28 accounts', () => {
    const liveAccounts = liveDataset.accounts.map((a) => ({ ...a, accountId: a.id }));
    const liveTxs = liveDataset.transactions.map((t) => ({ ...t, txId: t.id }));
    const result = parseAndValidateTransactionCsv(SAMPLE_CSV, {
      accounts: liveAccounts,
      existingTransactions: liveTxs
    });

    expect(result.headerErrors).toHaveLength(0);
    expect(result.rejectedRows).toHaveLength(0);
    expect(result.validRows).toHaveLength(4);
    for (const row of result.validRows) {
      expect(row.from).toMatch(/^A(0[1-9]|1[0-9]|2[0-8])$/);
      expect(row.to).toMatch(/^A(0[1-9]|1[0-9]|2[0-8])$/);
    }
  });
});
