import Papa from 'papaparse';

export const REQUIRED_CSV_COLUMNS = ['txId', 'from', 'to', 'amount', 'channel', 'timestamp'];
export const SUPPORTED_CHANNELS = ['UPI', 'IMPS', 'NEFT', 'RTGS'];

/**
 * S3 – Parses and validates transaction CSV text using PapaParse.
 */
export function parseAndValidateTransactionCsv(csvText, { accounts = [], existingTransactions = [] } = {}) {
  if (!csvText || typeof csvText !== 'string' || !csvText.trim()) {
    return {
      validRows: [],
      rejectedRows: [],
      headerErrors: ['CSV input is empty.'],
      totalRows: 0
    };
  }

  const parsed = Papa.parse(csvText.trim(), {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => h.trim()
  });

  const fields = parsed.meta?.fields || [];
  const missingColumns = REQUIRED_CSV_COLUMNS.filter((col) => !fields.includes(col));

  if (missingColumns.length > 0) {
    return {
      validRows: [],
      rejectedRows: [],
      headerErrors: [`Missing required columns: ${missingColumns.join(', ')}`],
      totalRows: parsed.data.length
    };
  }

  const knownAccounts = new Set(accounts.map((a) => a.accountId));
  const seenTxIds = new Set(existingTransactions.map((t) => t.txId));
  const parseErrorsByRow = new Map();

  for (const err of parsed.errors || []) {
    if (typeof err.row === 'number') {
      const list = parseErrorsByRow.get(err.row) || [];
      list.push(err.message || 'Malformed CSV record');
      parseErrorsByRow.set(err.row, list);
    }
  }

  const validRows = [];
  const rejectedRows = [];

  parsed.data.forEach((rawRow, idx) => {
    const rowNumber = idx + 2; // 1-indexed + header row
    const reasons = [...(parseErrorsByRow.get(idx) || [])];

    const txId = String(rawRow.txId ?? '').trim();
    const from = String(rawRow.from ?? '').trim();
    const to = String(rawRow.to ?? '').trim();
    const channel = String(rawRow.channel ?? '').trim().toUpperCase();
    const timestamp = String(rawRow.timestamp ?? '').trim();
    const note = rawRow.note !== undefined ? String(rawRow.note).trim() : 'CSV Import';
    const rawAmount = String(rawRow.amount ?? '').trim();
    const amount = Number(rawAmount);

    if (!txId) {
      reasons.push('Missing txId');
    } else if (seenTxIds.has(txId)) {
      reasons.push(`Duplicate txId (${txId})`);
    }

    if (!from) {
      reasons.push('Missing sender account (from)');
    } else if (!knownAccounts.has(from)) {
      reasons.push(`Unknown sender account: ${from}`);
    }

    if (!to) {
      reasons.push('Missing receiver account (to)');
    } else if (!knownAccounts.has(to)) {
      reasons.push(`Unknown receiver account: ${to}`);
    }

    if (from && to && from === to) {
      reasons.push('Sender and receiver cannot be the same');
    }

    if (rawAmount === '' || !Number.isFinite(amount) || amount <= 0) {
      reasons.push('Amount must be a positive number');
    }

    if (!SUPPORTED_CHANNELS.includes(channel)) {
      reasons.push(`Unsupported channel "${channel || 'EMPTY'}" (expected UPI, IMPS, NEFT, or RTGS)`);
    }

    if (!timestamp || Number.isNaN(Date.parse(timestamp))) {
      reasons.push('Invalid or missing ISO timestamp');
    }

    if (rawRow.__parsed_extra && rawRow.__parsed_extra.length > 0) {
      reasons.push('Malformed row: extra unmapped columns');
    }

    if (reasons.length > 0) {
      rejectedRows.push({
        rowNumber,
        raw: rawRow,
        reasons
      });
    } else {
      seenTxIds.add(txId);
      validRows.push({
        txId,
        from,
        to,
        amount,
        channel,
        timestamp: new Date(timestamp).toISOString(),
        note
      });
    }
  });

  return {
    validRows,
    rejectedRows,
    headerErrors: [],
    totalRows: parsed.data.length
  };
}
