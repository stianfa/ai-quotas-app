import test from 'node:test';
import assert from 'node:assert/strict';

import { claudeKeychainAccount, loadCreds } from '../src/providers/claude.js';

const login = (accessToken) => JSON.stringify({ claudeAiOauth: { accessToken, refreshToken: 'r' } });

/** A fake keychain: `own` is the item under the user's account, `first` what a service-only lookup returns. */
function keychain({ own = null, first = null }) {
  return async (service, account) => (account ? own : first);
}

test('claudeKeychainAccount follows Claude Code: $USER, then the OS user name', () => {
  assert.equal(claudeKeychainAccount({ USER: 'alex' }, () => 'other'), 'alex');
  assert.equal(claudeKeychainAccount({}, () => 'sam.k'), 'sam.k');
});

test('claudeKeychainAccount falls back to claude-code-user for unusable names', () => {
  assert.equal(claudeKeychainAccount({ USER: 'CORP\\alex' }, () => 'x'), 'claude-code-user');
  assert.equal(claudeKeychainAccount({ USER: 'Alex Smith' }, () => 'x'), 'claude-code-user');
  assert.equal(claudeKeychainAccount({}, () => { throw new Error('no passwd entry'); }), 'claude-code-user');
});

test('loadCreds prefers the item under the user account over the first one found', async () => {
  const creds = await loadCreds({
    readKeychain: keychain({ own: login('live'), first: login('stale') }),
    readFile: async () => null,
  });
  assert.equal(creds.claudeAiOauth.accessToken, 'live');
});

test('loadCreds skips an emptied or unparseable own item and falls back', async () => {
  for (const own of [login(''), '{}', 'not json']) {
    const creds = await loadCreds({
      readKeychain: keychain({ own, first: login('working') }),
      readFile: async () => null,
    });
    assert.equal(creds.claudeAiOauth.accessToken, 'working', `own item ${own}`);
  }
});

test('loadCreds falls back to the credentials file, and returns null when nothing is usable', async () => {
  const file = { claudeAiOauth: { accessToken: 'from-file' } };
  assert.equal(
    (await loadCreds({ readKeychain: keychain({}), readFile: async () => file })).claudeAiOauth.accessToken,
    'from-file',
  );
  assert.equal(
    await loadCreds({ readKeychain: keychain({ own: login('') }), readFile: async () => ({ claudeAiOauth: {} }) }),
    null,
  );
});
