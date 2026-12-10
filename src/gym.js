/**
 * Fraud Gym stub (Stage 0 placeholder).
 * Replaced in Stage 3 with evasion scenario evaluation.
 *
 * @param {object} scenario - Scenario descriptor or dataset payload.
 * @returns {{ detectedByRules: boolean, detectedByModel: boolean, notes: string }}
 */
export function runGym(scenario = {}) {
  const name = scenario?.name || scenario?.id || 'placeholder-scenario';
  return {
    detectedByRules: false,
    detectedByModel: false,
    notes: `Stub result for ${name}; synthetic data only (Fraud Gym not yet wired to Stage 3 scenarios).`,
  };
}
