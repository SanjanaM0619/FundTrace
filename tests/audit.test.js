import { describe, expect, it } from 'vitest';
import { createAuditEntry, verifyAuditLog } from '../src/audit.js';

describe('Hash-Chained Audit Log (S1)', () => {
  async function buildSampleLog() {
    const e1 = await createAuditEntry({
      previousEntries: [],
      timestamp: '2026-12-10T10:00:00Z',
      actor: 'INV-01',
      action: 'CASE_OPENED',
      targetId: 'CASE-2026-001'
    });
    const e2 = await createAuditEntry({
      previousEntries: [e1],
      timestamp: '2026-12-10T10:01:00Z',
      actor: 'INV-01',
      action: 'NOTICE_ACKNOWLEDGED',
      targetId: 'NTC-1001'
    });
    const e3 = await createAuditEntry({
      previousEntries: [e1, e2],
      timestamp: '2026-12-10T10:02:00Z',
      actor: 'INV-01',
      action: 'REPORT_GENERATED',
      targetId: 'CASE-2026-001'
    });
    return [e1, e2, e3];
  }

  it('verifies a valid SHA-256 hash chain', async () => {
    const log = await buildSampleLog();
    const res = await verifyAuditLog(log);
    expect(res.valid).toBe(true);
    expect(res.issues).toHaveLength(0);
  });

  it('detects modified entry content', async () => {
    const log = await buildSampleLog();
    log[1] = { ...log[1], action: 'TAMPERED_ACTION' };
    const res = await verifyAuditLog(log);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.type === 'HASH_TAMPERED')).toBe(true);
  });

  it('detects missing entries (head, middle, or tail with expectedCount)', async () => {
    const log = await buildSampleLog();
    const missingMiddle = [log[0], log[2]];
    const resMiddle = await verifyAuditLog(missingMiddle);
    expect(resMiddle.valid).toBe(false);
    expect(resMiddle.issues.some((i) => i.type === 'CHAIN_BREAK')).toBe(true);

    const missingHead = [log[1], log[2]];
    const resHead = await verifyAuditLog(missingHead);
    expect(resHead.valid).toBe(false);

    const missingTail = [log[0], log[1]];
    const resTail = await verifyAuditLog(missingTail, { expectedCount: 3 });
    expect(resTail.valid).toBe(false);
  });

  it('detects reordered entries', async () => {
    const log = await buildSampleLog();
    const reordered = [log[0], log[2], log[1]];
    const res = await verifyAuditLog(reordered);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.type === 'SEQUENCE_MISMATCH' || i.type === 'CHAIN_BREAK')).toBe(true);
  });
});
