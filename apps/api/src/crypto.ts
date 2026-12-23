// Web Crypto only, so the same code runs on the server and in the browser preview.
const enc = new TextEncoder();
const b64 = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const ITERATIONS = 600_000; // OWASP guidance for PBKDF2-HMAC-SHA256

export const randomToken = (prefix = '') => prefix + b64(crypto.getRandomValues(new Uint8Array(32)));
export const sha256 = async (s: string) => b64(await crypto.subtle.digest('SHA-256', enc.encode(s)));

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, [
    'deriveBits',
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256),
  );
}
export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(await derive(password, salt, ITERATIONS))}`;
}
export async function verifyPassword(password: string, stored: string) {
  const [, n, salt, hash] = stored.split('$');
  const want = unb64(hash),
    got = await derive(password, unb64(salt), Number(n));
  let diff = want.length ^ got.length;
  for (let i = 0; i < want.length; i++) diff |= want[i] ^ got[i];
  return diff === 0;
}

const aesKey = async (secret: string) =>
  crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode(secret)), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
/** For credentials QORE must be able to use later, such as a GitHub token. `context` ties the ciphertext to its row. */
export async function encryptSecret(plain: string, secret: string, context: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return `v1.${b64(iv)}.${b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(context) }, await aesKey(secret), enc.encode(plain)))}`;
}
export async function decryptSecret(stored: string, secret: string, context: string) {
  const [, iv, data] = stored.split('.');
  return new TextDecoder().decode(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(iv), additionalData: enc.encode(context) },
      await aesKey(secret),
      unb64(data),
    ),
  );
}
