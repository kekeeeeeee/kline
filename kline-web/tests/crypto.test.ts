import { describe, expect, it } from 'vitest';
import { equalStr, mac, open, randomToken, requireSecret, seal, sha256, unb64u } from '../src/worker/crypto.ts';
import { isStrongPassword, normalizeEmail, str } from '../src/worker/validation.ts';

const key = 'unit-test-key-that-is-at-least-32-bytes-long';

describe('account encryption helpers', () => {
  it('generates unguessable random tokens with independent values', () => {
    const a = randomToken(24), b = randomToken(24);
    expect(a).not.toBe(b);
    expect(unb64u(a).byteLength).toBe(24);
  });
  it('authenticates ciphertext and rejects a tampered envelope', async () => {
    const sealed = await seal(key, 'invite-code', 'invite-secret');
    expect(sealed).not.toContain('invite-secret');
    expect(await open(key, 'invite-code', sealed)).toBe('invite-secret');
    const p = sealed.split('.'); p[2] = p[2].slice(0, -2) + (p[2].endsWith('AA') ? 'BB' : 'AA');
    await expect(open(key, 'invite-code', p.join('.'))).rejects.toThrow();
  });
  it('binds ciphertext to its purpose', async () => {
    const sealed = await seal(key, 'invite-code', 'same');
    await expect(open(key, 'totp', sealed)).rejects.toThrow();
    await expect(open('another-test-secret-value-that-is-long-enough', 'invite-code', sealed)).rejects.toThrow();
  });
  it('uses a distinct key per purpose and compares in constant length-safe function', async () => {
    expect(await mac(key, 'rate:a', 'subject')).not.toBe(await mac(key, 'rate:b', 'subject'));
    expect(equalStr('abc', 'abc')).toBe(true); expect(equalStr('abc', 'abd')).toBe(false); expect(equalStr('abc', 'ab')).toBe(false);
    expect(await sha256('x')).not.toContain('x');
  });
  it('fails closed when secret is absent or too short', () => {
    expect(() => requireSecret(undefined)).toThrow(); expect(() => requireSecret('short')).toThrow();
  });
});

describe('auth input validation', () => {
  it('normalizes valid email and rejects malformed values', () => {
    expect(normalizeEmail('  A.User@Example.COM ')).toBe('a.user@example.com');
    expect(normalizeEmail('not-an-email')).toBeNull(); expect(normalizeEmail(123)).toBeNull();
  });
  it('enforces long passphrases without composition rules', () => {
    expect(isStrongPassword('correct horse battery staple')).toBe(true);
    expect(isStrongPassword('简短密码但长度也不够')).toBe(false);
    expect(isStrongPassword('a'.repeat(129))).toBe(false);
    expect(isStrongPassword(123456789012)).toBe(false);
  });
  it('rejects empty input and oversized strings', () => {
    expect(str('  ', 10)).toBeNull(); expect(str('x'.repeat(11), 10)).toBeNull(); expect(str('ok', 2)).toBe('ok');
  });
});
