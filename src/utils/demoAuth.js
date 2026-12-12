const STORAGE_KEY_INVESTIGATOR_AUTH = 'fundtrace_demo_investigator_auth_v1';

// Clearly labeled simulated demo-only credentials (NOT production security).
// Deployers or tests may override via Vite environment variables:
//   VITE_DEMO_OFFICER_USER
//   VITE_DEMO_OFFICER_PASS
const DEFAULT_DEMO_OFFICER_USER = 'officer.demo';
const DEFAULT_DEMO_OFFICER_PASS = 'fundtrace-demo';

export const IS_SIMULATED_DEMO_AUTH = true;

export function getDemoOfficerConfig() {
  const envUser =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_DEMO_OFFICER_USER
      ? String(import.meta.env.VITE_DEMO_OFFICER_USER).trim()
      : '';
  const envPass =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_DEMO_OFFICER_PASS
      ? String(import.meta.env.VITE_DEMO_OFFICER_PASS)
      : '';

  return {
    username: envUser || DEFAULT_DEMO_OFFICER_USER,
    passcode: envPass || DEFAULT_DEMO_OFFICER_PASS,
    isSimulatedDemo: IS_SIMULATED_DEMO_AUTH
  };
}

export function verifyDemoOfficerCredentials(usernameInput, passwordInput) {
  const username = typeof usernameInput === 'string' ? usernameInput.trim() : '';
  const password = typeof passwordInput === 'string' ? passwordInput : '';

  if (!username && !password) {
    return {
      ok: false,
      username: null,
      reason: 'Officer username and password are required.',
      isSimulatedDemo: IS_SIMULATED_DEMO_AUTH
    };
  }
  if (!username) {
    return {
      ok: false,
      username: null,
      reason: 'Please enter your officer username.',
      isSimulatedDemo: IS_SIMULATED_DEMO_AUTH
    };
  }
  if (!password) {
    return {
      ok: false,
      username: null,
      reason: 'Please enter your password.',
      isSimulatedDemo: IS_SIMULATED_DEMO_AUTH
    };
  }

  const cfg = getDemoOfficerConfig();
  const userMatches = username.toLowerCase() === cfg.username.toLowerCase();
  const passMatches = password === cfg.passcode;

  if (!userMatches || !passMatches) {
    return {
      ok: false,
      username: null,
      reason: 'Invalid officer username or password.',
      isSimulatedDemo: IS_SIMULATED_DEMO_AUTH
    };
  }

  return {
    ok: true,
    username: cfg.username,
    reason: null,
    isSimulatedDemo: IS_SIMULATED_DEMO_AUTH
  };
}

export function readInvestigatorSession() {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY_INVESTIGATOR_AUTH);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.authenticated === true && typeof parsed.username === 'string' && parsed.username) {
      return parsed.username;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeInvestigatorSession(username) {
  if (typeof window === 'undefined' || !window.sessionStorage || !username) return;
  try {
    window.sessionStorage.setItem(
      STORAGE_KEY_INVESTIGATOR_AUTH,
      JSON.stringify({ authenticated: true, username })
    );
  } catch {
    // Ignore storage restriction errors
  }
}

export function clearInvestigatorSession() {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY_INVESTIGATOR_AUTH);
  } catch {
    // Ignore storage restriction errors
  }
}
