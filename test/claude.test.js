import test from 'node:test';
import assert from 'node:assert/strict';

import { claudeKeychainAccount } from '../src/providers/claude.js';

test('claudeKeychainAccount follows Claude Code: $USER, then the OS user name', () => {
  assert.equal(claudeKeychainAccount({ USER: 'alex' }, () => 'other'), 'alex');
  assert.equal(claudeKeychainAccount({}, () => 'sam.k'), 'sam.k');
});

test('claudeKeychainAccount falls back to claude-code-user for unusable names', () => {
  assert.equal(claudeKeychainAccount({ USER: 'CORP\\alex' }, () => 'x'), 'claude-code-user');
  assert.equal(claudeKeychainAccount({ USER: 'Alex Smith' }, () => 'x'), 'claude-code-user');
  assert.equal(claudeKeychainAccount({}, () => { throw new Error('no passwd entry'); }), 'claude-code-user');
});
