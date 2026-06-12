const ALGO = "AES-GCM";
const IV_LENGTH = 12;
const KEY_LENGTH = 256;

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

async function importKey(key: string): Promise<CryptoKey> {
  const raw = hexToBytes(key);
  if (raw.length !== KEY_LENGTH / 8) {
    throw new Error(`ENCRYPTION_KEY must be ${KEY_LENGTH / 8} bytes (64 hex chars)`);
  }
  return crypto.subtle.importKey("raw", raw, { name: ALGO }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encrypt(plaintext: string, key: string): Promise<string> {
  const cryptoKey = await importKey(key);
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const encoded = new TextEncoder().encode(plaintext);
  const ciphertext = await crypto.subtle.encrypt(
    { name: ALGO, iv },
    cryptoKey,
    encoded,
  );
  // Concat iv + ciphertext (which includes the GCM tag)
  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(ciphertext), iv.length);
  return btoa(String.fromCharCode(...combined));
}

export async function decrypt(encrypted: string, key: string): Promise<string> {
  const cryptoKey = await importKey(key);
  const combined = Uint8Array.from(atob(encrypted), (c) => c.charCodeAt(0));
  const iv = combined.slice(0, IV_LENGTH);
  const ciphertext = combined.slice(IV_LENGTH);
  const decrypted = await crypto.subtle.decrypt(
    { name: ALGO, iv },
    cryptoKey,
    ciphertext,
  );
  return new TextDecoder().decode(decrypted);
}
