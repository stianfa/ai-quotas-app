import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import {
  makeWindow, ok, fail, readJson, keychainGet, fetchWithTimeout,
} from './base.js';

const KEYCHAIN_SERVICE = 'Claude Code-credentials';
const CREDS_FILE = join(homedir(), '.claude', '.credentials.json');
const API = 'https://api.anthropic.com/v1/messages';

// Claude Code identifies itself with this system prompt; OAuth tokens are only
// accepted on requests that carry it.
const SYSTEM_PROMPT = "You are Claude Code, Anthropic's official CLI for Claude.";

/**
 * The account Claude Code files its keychain item under: `$USER`, else the OS
 * user name, and `claude-code-user` when neither is usable (as of Claude Code
 * 2.1.325).
 */
export function claudeKeychainAccount(env = process.env, osUser = () => userInfo().username) {
  let name;
  try {
    name = env.USER || osUser();
  } catch {
    return 'claude-code-user';
  }
  return /^[a-zA-Z0-9._-]+$/.test(name) ? name : 'claude-code-user';
}

/** Only a login with an access token counts; a cleared item has empty strings. */
function usable(creds) {
  return creds?.claudeAiOauth?.accessToken ? creds : null;
}

function parseCreds(raw) {
  try {
    return usable(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * Credentials live in the keychain on macOS and a dotfile elsewhere.
 *
 * Ask for Claude Code's own keychain item first: a lookup by service alone
 * returns whichever item comes first, and a stray second item (an older AI
 * Quotas build wrote one under "default") would then shadow the login Claude
 * Code actually keeps fresh. Each source is taken only if it holds a usable
 * login, so an emptied item can't hide a working one behind it.
 */
export async function loadCreds({ readKeychain = keychainGet, readFile = readJson } = {}) {
  return parseCreds(await readKeychain(KEYCHAIN_SERVICE, claudeKeychainAccount()))
    ?? parseCreds(await readKeychain(KEYCHAIN_SERVICE))
    ?? usable(await readFile(CREDS_FILE));
}

async function getAccessToken() {
  const creds = await loadCreds();
  if (!creds) return null;
  const oauth = creds.claudeAiOauth;
  // Credential stores belong to Claude Code. Never mutate them or race its
  // rotating refresh token; ask the user to let the owning CLI refresh instead.
  if (oauth.expiresAt && oauth.expiresAt - Date.now() < 60_000) {
    throw new Error('Claude Code login needs refreshing — run `claude` once');
  }
  return oauth.accessToken;
}

function num(headers, key) {
  const v = headers.get(key);
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Anthropic reports quota only on real API responses, so we send the smallest
 * possible request (1 token, cheapest model) and read the response headers.
 */
export async function fetchClaude() {
  const id = 'claude';
  const name = 'Claude';
  let token;
  try {
    token = await getAccessToken();
  } catch (e) {
    return fail({ id, name, error: e.message, hint: 'Run `claude` and sign in again.' });
  }
  if (!token) {
    return fail({
      id, name,
      error: 'no Claude Code credentials found',
      hint: 'Install Claude Code and sign in — this reads the same login.',
    });
  }

  let res;
  try {
    res = await fetchWithTimeout(API, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'oauth-2025-04-20',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 1,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
  } catch (e) {
    return fail({ id, name, error: `network error: ${e.message}` });
  }

  // A 429 still carries the quota headers, which is exactly when they matter most.
  if (!res.ok && res.status !== 429) {
    const body = await res.text().catch(() => '');
    const detail = body.slice(0, 200);
    return fail({
      id, name,
      error: `HTTP ${res.status}${detail ? `: ${detail}` : ''}`,
      hint: res.status === 401 ? 'Token rejected — run `claude` to sign in again.' : null,
    });
  }
  res.body?.cancel?.().catch(() => {});

  const h = res.headers;
  const pct = (k) => {
    const v = num(h, k);
    return v == null ? null : v * 100; // headers report 0..1
  };

  const windows = [
    makeWindow({
      id: 'five_hour',
      label: '5-hour session',
      usedPercent: pct('anthropic-ratelimit-unified-5h-utilization'),
      resetsAt: num(h, 'anthropic-ratelimit-unified-5h-reset'),
    }),
    makeWindow({
      id: 'seven_day',
      label: '7-day',
      usedPercent: pct('anthropic-ratelimit-unified-7d-utilization'),
      resetsAt: num(h, 'anthropic-ratelimit-unified-7d-reset'),
    }),
  ];

  // Overage only applies to some plans; show it only when it's actually in play.
  const overageStatus = h.get('anthropic-ratelimit-unified-overage-status');
  const overagePct = pct('anthropic-ratelimit-unified-overage-utilization');
  if (overageStatus && overageStatus !== 'not_enabled' && overagePct != null) {
    windows.push(makeWindow({
      id: 'overage',
      label: 'Overage',
      usedPercent: overagePct,
      resetsAt: num(h, 'anthropic-ratelimit-unified-overage-reset'),
    }));
  }

  const creds = await loadCreds();
  const status = h.get('anthropic-ratelimit-unified-status');

  return ok({
    id, name,
    plan: creds?.claudeAiOauth?.subscriptionType ?? null,
    windows,
    extra: {
      status,
      // Which window the service considers binding right now.
      representative: h.get('anthropic-ratelimit-unified-representative-claim'),
      rateLimited: status === 'rejected' || res.status === 429,
    },
  });
}
