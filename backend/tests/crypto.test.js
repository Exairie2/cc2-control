import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptSecret, encryptSecret, hashPassword, verifyPassword } from '../src/auth/crypto.js';

test('password hash verifies and rejects wrong password', async () => {
  const h = await hashPassword('correct horse battery');
  assert.ok(h.startsWith('scrypt$'));
  assert.equal(await verifyPassword('correct horse battery', h), true);
  assert.equal(await verifyPassword('wrong', h), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
});

test('secret encryption round-trips and is randomized', () => {
  const a = encryptSecret('printer-pass');
  const b = encryptSecret('printer-pass');
  assert.notEqual(a, b);
  assert.equal(decryptSecret(a), 'printer-pass');
  assert.equal(encryptSecret(''), '');
  assert.throws(() => decryptSecret(a.slice(0, -4) + 'AAAA'));
});
