/**
 * Server-side AES-GCM helpers for encrypting tenant credentials at rest.
 *
 * Ciphertext format: enc:v1:<base64(iv || ciphertext+tag)>
 *
 * Key material comes from CREDENTIAL_ENCRYPTION_KEY (preferred) or
 * LICENSE_SECRET. Never log plaintext or the derived key.
 */

const ENC_PREFIX = "enc:v1:";

function getRawKeyMaterial(): string {
  const key =
    Deno.env.get("CREDENTIAL_ENCRYPTION_KEY") ||
    Deno.env.get("LICENSE_SECRET") ||
    "";
  if (!key || key.length < 16) {
    throw new Error(
      "CREDENTIAL_ENCRYPTION_KEY (or LICENSE_SECRET) must be set to encrypt credentials",
    );
  }
  return key;
}

async function importAesKey(): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const material = enc.encode(getRawKeyMaterial());
  // Hash to a fixed 256-bit key so passphrase length is flexible.
  const digest = await crypto.subtle.digest("SHA-256", material);
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function b64Encode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function b64Decode(str: string): Uint8Array {
  const binary = atob(str);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** True when the value is already in enc:v1 form. */
export function isEncryptedSecret(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(ENC_PREFIX);
}

/**
 * Encrypt a UTF-8 secret. Empty/nullish input returns empty string (clears storage).
 * Values already encrypted are returned unchanged (idempotent re-save).
 */
export async function encryptSecret(plaintext: string | null | undefined): Promise<string> {
  if (plaintext == null || plaintext === "") return "";
  if (isEncryptedSecret(plaintext)) return plaintext;

  const key = await importAesKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(plaintext),
  );
  const cipher = new Uint8Array(cipherBuf);
  const packed = new Uint8Array(iv.length + cipher.length);
  packed.set(iv, 0);
  packed.set(cipher, iv.length);
  return ENC_PREFIX + b64Encode(packed);
}

/**
 * Decrypt an enc:v1 value. Legacy plaintext (no prefix) is returned as-is so
 * one-time migration can re-encrypt on next write.
 */
export async function decryptSecret(stored: string | null | undefined): Promise<string> {
  if (stored == null || stored === "") return "";
  if (!isEncryptedSecret(stored)) return stored;

  const packed = b64Decode(stored.slice(ENC_PREFIX.length));
  if (packed.length < 13) throw new Error("Invalid encrypted secret payload");
  const iv = packed.slice(0, 12);
  const cipher = packed.slice(12);
  const key = await importAesKey();
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    key,
    cipher,
  );
  return new TextDecoder().decode(plainBuf);
}
