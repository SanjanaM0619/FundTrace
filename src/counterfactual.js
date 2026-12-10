/**
 * Counterfactual explanation stub (Stage 0 placeholder).
 * Replaced in Stage 4 with single-change counterfactual checks via detect().
 *
 * @param {object} alert - Flag/alert object from detect().
 * @param {object} _dataset - { accounts, transactions } dataset (unused in stub).
 * @returns {Array<{ alertId: number | string, change: string, stillFires: boolean, explanation: string }>}
 */
export function counterfactuals(alert = {}, _dataset = null) {
  const alertId = alert?.id ?? 'stub-alert';
  return [
    {
      alertId,
      change: 'Stub change: no perturbation applied yet',
      stillFires: true,
      explanation: 'Placeholder counterfactual stub (Stage 4 not yet implemented). Synthetic data only.',
    },
  ];
}
