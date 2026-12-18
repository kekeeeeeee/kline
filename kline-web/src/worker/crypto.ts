const te = new TextEncoder();
const td = new TextDecoder();
export function b64u(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64u(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]{1,4096}$/.test(value)) throw new Error('Invalid encoding');
  const s = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
export function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes); crypto.getRandomValues(b); return b64u(b);
}
export async function sha256(value: string): Promise<string> {
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(value))));
}
export function equalStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}
export function requireSecret(secret: string | undefined): string {
  if (!secret || te.encode(secret).byteLength < 32) throw new Error('APP_SECRET is missing or shorter than 32 bytes');
  return secret;
}
async function hkdf(secret: string, purpose: string): Promise<ArrayBuffer> {
  const base = await crypto.subtle.importKey('raw', te.encode(secret), 'HKDF', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('kline-v1'), info: te.encode(purpose) }, base, 256);
}
export async function mac(secret: string, purpose: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', await hkdf(secret, purpose), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, te.encode(value))));
}
async function aesKey(secret: string, purpose: string, usage: ('encrypt'|'decrypt')[]): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', await hkdf(secret, purpose), { name: 'AES-GCM' }, false, usage);
}
export async function seal(secret: string, purpose: string, value: string): Promise<string> {
  const iv = new Uint8Array(12); crypto.getRandomValues(iv);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(purpose) }, await aesKey(secret, purpose, ['encrypt']), te.encode(value));
  return `v1.${b64u(iv)}.${b64u(new Uint8Array(ct))}`;
}
export async function open(secret: string, purpose: string, sealed: string): Promise<string> {
  const parts = sealed.split('.'); if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('Unsupported sealed value');
  const iv = unb64u(parts[1]); if (iv.byteLength !== 12) throw new Error('Invalid sealed value');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: te.encode(purpose) }, await aesKey(secret, purpose, ['decrypt']), unb64u(parts[2]));
  return td.decode(pt);
}
