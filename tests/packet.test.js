import { describe, expect, it } from 'vitest';
import notices from '../sample_data/bank_notices.json';
import { exportLienPacketCsv, generateLienPacket, SIMULATED_PACKET_DISCLAIMER } from '../src/packet.js';

describe('Lien Request Packet (S2)', () => {
  it('generates simulated lien request packet with masked account ID and exports CSV', () => {
    const packet = generateLienPacket(notices[0], { simulatedTime: '2026-12-10T10:05:00Z' });

    expect(packet.disclaimer).toBe(SIMULATED_PACKET_DISCLAIMER);
    expect(packet.maskedAccountId).toBe('ACC-**02');
    expect(packet.sendingBank).toBe('Apex Demo Bank');
    expect(packet.receivingBank).toBe('Meridian Simulated Bank');
    expect(packet.provableAmount).toBe(68000);
    expect(packet.contestedAmount).toBe(29500);
    expect(packet.detectionReasons.map((r) => r.label)).toContain('Structuring / Smurfing');

    const csv = exportLienPacketCsv(packet);
    expect(csv).toContain('SIMULATED DEMONSTRATION DOCUMENT');
    expect(csv).toContain('ACC-**02');
    expect(csv).toContain('CASE-2026-001');
  });
});
