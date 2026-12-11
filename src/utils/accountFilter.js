/**
 * Extracts strictly the information related to a single selected accountId.
 */
export function getAccountOnlyData({
  accountId,
  accounts = [],
  transactions = [],
  findings = [],
  notices = [],
  auditLog = []
}) {
  if (!accountId) return null;

  const account = accounts.find((a) => a.accountId === accountId) || null;

  const accountTransactions = [...transactions]
    .filter((tx) => tx.from === accountId || tx.to === accountId)
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

  const txIdSet = new Set(accountTransactions.map((tx) => tx.txId));

  const accountFindings = findings.filter(
    (f) => f.accountId === accountId || (f.relatedAccountIds || []).includes(accountId)
  );
  const caseIdSet = new Set(accountFindings.map((f) => f.caseId));

  const accountNotices = notices.filter(
    (n) =>
      n.toAccount === accountId ||
      (n.txIds || []).some((id) => txIdSet.has(id))
  );
  const noticeIdSet = new Set(accountNotices.map((n) => n.noticeId));

  const accountAudit = auditLog.filter(
    (entry) =>
      entry.actor === `CUST-${accountId}` ||
      entry.targetId === accountId ||
      txIdSet.has(entry.targetId) ||
      caseIdSet.has(entry.targetId) ||
      noticeIdSet.has(entry.targetId) ||
      entry.details?.from === accountId ||
      entry.details?.to === accountId
  );

  const totalSent = accountTransactions
    .filter((t) => t.from === accountId)
    .reduce((sum, t) => sum + Number(t.amount || 0), 0);

  const totalReceived = accountTransactions
    .filter((t) => t.to === accountId)
    .reduce((sum, t) => sum + Number(t.amount || 0), 0);

  return {
    accountId,
    account,
    transactions: accountTransactions,
    findings: accountFindings,
    notices: accountNotices,
    auditLog: accountAudit,
    summary: {
      totalSent,
      totalReceived,
      txCount: accountTransactions.length,
      caseCount: accountFindings.length,
      noticeCount: accountNotices.length
    }
  };
}
