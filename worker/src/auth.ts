/**
 * Verifies Firebase ID tokens inside Cloudflare Workers using Google's public JWKS
 * and the Web Crypto API (RS256), with zero Node.js dependencies.
 */
interface JwkKey {
  kid: string;
  n: string;
  e: string;
  kty: string;
  alg: string;
}

const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let cachedKeys: { keys: JwkKey[]; expiresAt: number } | null = null;

function base64UrlToUint8Array(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function fetchJwks(): Promise<JwkKey[]> {
  if (cachedKeys && Date.now() < cachedKeys.expiresAt) {
    return cachedKeys.keys;
  }
  const res = await fetch(JWKS_URL);
  if (!res.ok) throw new Error('Failed to fetch Firebase JWKS');
  const body = (await res.json()) as { keys: JwkKey[] };
  cachedKeys = { keys: body.keys, expiresAt: Date.now() + 3600_000 };
  return body.keys;
}

export async function verifyFirebaseIdToken(
  token: string,
  projectId: string,
): Promise<{ uid: string; email?: string; email_verified?: boolean }> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT');
  const [headerB64, payloadB64, sigB64] = parts;

  const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(headerB64))) as {
    kid: string;
    alg: string;
  };
  const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64))) as {
    sub: string;
    aud: string;
    iss: string;
    exp: number;
    iat: number;
    email?: string;
    email_verified?: boolean;
  };

  if (header.alg !== 'RS256') throw new Error('Unsupported JWT algorithm');
  if (payload.aud !== projectId) throw new Error('Token audience mismatch');
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('Token issuer mismatch');
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp <= now) throw new Error('Token expired');
  if (!payload.sub) throw new Error('Token missing subject');

  const keys = await fetchJwks();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Matching JWKS key not found');

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );

  const encoded = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signedData = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  signedData.set(encoded);
  const signature = base64UrlToUint8Array(sigB64);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, signature, signedData);
  if (!valid) throw new Error('Invalid token signature');

  return {
    uid: payload.sub,
    email: payload.email,
    email_verified: payload.email_verified,
  };
}
