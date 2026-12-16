import { formatSecret } from "../../domain/secret";

/** A new secret: the secret part of agent tokens, sessions, entry tickets and visit cookies. */
export function randomSecret(): string {
  return formatSecret(crypto.getRandomValues(new Uint8Array(32)));
}

/** Hex SHA-256 of a credential: the only form in which the directory stores or receives one. */
export async function credentialDigest(secret: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
