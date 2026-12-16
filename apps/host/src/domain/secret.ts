// The form of every Bricole secret: 32 random bytes written as 43 base64url
// characters, which the session, artifact and visit cookies, entry tickets and share links all
// take. The caller draws the bytes, as formatId's do, so this stays pure.

/** A value with a secret's form, before its digest is looked up. */
export const secretPattern = /^[A-Za-z0-9_-]{43}$/;

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** `random`, 32 bytes, as 43 base64url characters without padding (RFC 4648 §5). */
export function formatSecret(random: Uint8Array): string {
  if (random.length !== 32) throw new RangeError("formatSecret needs exactly 32 random bytes");
  let text = "";
  for (let at = 0; at < random.length; at += 3) {
    const [a = 0, b = 0, c = 0] = random.subarray(at, at + 3);
    const bits = (a << 16) | (b << 8) | c;
    const chars = Math.min(4, Math.ceil(((random.length - at) * 8) / 6));
    for (let i = 0; i < chars; i++) text += alphabet[(bits >> (18 - 6 * i)) & 63];
  }
  return text;
}
