export interface PushSubscriptionRecord {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const bin = atob(normalized + padding);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, toArrayBuffer(data));
  return new Uint8Array(sig);
}

async function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  // RFC 5869 single-block expand (length <= 32 for SHA-256)
  const blockInput = concatBytes(info, new Uint8Array([1]));
  const okm = await hmacSha256(prk, blockInput);
  return okm.slice(0, length);
}

async function createVapidAuthorizationHeader(params: {
  endpoint: string;
  subject: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
}): Promise<string> {
  const url = new URL(params.endpoint);
  const audience = `${url.protocol}//${url.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

  const headerB64 = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = base64UrlEncode(
    new TextEncoder().encode(
      JSON.stringify({
        aud: audience,
        exp,
        sub: params.subject || 'mailto:hello@example.com',
      }),
    ),
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const pubRaw = base64UrlDecode(params.vapidPublicKey);
  if (pubRaw.length !== 65 || pubRaw[0] !== 0x04) {
    throw new Error('VAPID_PUBLIC_KEY must be an uncompressed 65-byte P-256 key (base64url)');
  }
  const xB64 = base64UrlEncode(pubRaw.slice(1, 33));
  const yB64 = base64UrlEncode(pubRaw.slice(33, 65));

  const signingKey = await crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: xB64,
      y: yB64,
      d: params.vapidPrivateKey.trim(),
      ext: true,
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );

  const signatureBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    toArrayBuffer(new TextEncoder().encode(signingInput)),
  );
  const sigB64 = base64UrlEncode(new Uint8Array(signatureBuf));
  return `vapid t=${signingInput}.${sigB64}, k=${params.vapidPublicKey}`;
}

async function encryptWebPushPayload(
  subscription: PushSubscriptionRecord,
  payloadJson: string,
): Promise<Uint8Array> {
  const uaPublicBytes = base64UrlDecode(subscription.keys.p256dh);
  const authSecret = base64UrlDecode(subscription.keys.auth);

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(uaPublicBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  const ephKeyPair = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )) as CryptoKeyPair;

  const sharedSecretBuf = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaPublicKey },
    ephKeyPair.privateKey,
    256,
  );
  const sharedSecret = new Uint8Array(sharedSecretBuf);

  const asPublicBuf = await crypto.subtle.exportKey('raw', ephKeyPair.publicKey);
  const asPublicBytes = new Uint8Array(asPublicBuf);

  const prkKey = await hmacSha256(authSecret, sharedSecret);
  const keyInfo = concatBytes(new TextEncoder().encode('WebPush: info\0'), uaPublicBytes, asPublicBytes);
  const ikm = await hkdfExpand(prkKey, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmacSha256(salt, ikm);

  const cek = await hkdfExpand(prk, new TextEncoder().encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpand(prk, new TextEncoder().encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey('raw', toArrayBuffer(cek), { name: 'AES-GCM' }, false, ['encrypt']);
  const plaintext = concatBytes(new TextEncoder().encode(payloadJson), new Uint8Array([0x02]));

  const encryptedBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonce) },
    aesKey,
    toArrayBuffer(plaintext),
  );
  const ciphertext = new Uint8Array(encryptedBuf);

  const header = new Uint8Array(16 + 4 + 1 + asPublicBytes.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublicBytes.length;
  header.set(asPublicBytes, 21);

  return concatBytes(header, ciphertext);
}

export async function sendWebPushNotification(params: {
  subscription: PushSubscriptionRecord;
  payload: { title: string; body: string; url?: string };
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
}): Promise<{ ok: boolean; expired?: boolean; status: number }> {
  if (!params.vapidPublicKey || !params.vapidPrivateKey) {
    return { ok: false, status: 0 };
  }

  const body = await encryptWebPushPayload(params.subscription, JSON.stringify(params.payload));
  const authorization = await createVapidAuthorizationHeader({
    endpoint: params.subscription.endpoint,
    subject: params.vapidSubject,
    vapidPublicKey: params.vapidPublicKey,
    vapidPrivateKey: params.vapidPrivateKey,
  });

  const res = await fetch(params.subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
    },
    body: toArrayBuffer(body),
  });

  if (res.status === 404 || res.status === 410) {
    return { ok: false, expired: true, status: res.status };
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Web Push error (${res.status}): ${errText}`);
  }
  return { ok: true, status: res.status };
}
