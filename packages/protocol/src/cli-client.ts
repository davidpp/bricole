import { z } from "zod";

/**
 * Where a host answers the OAuth client its own CLI signs in with. Public: a client ID is no
 * secret, and the client may only send its codes to this computer.
 */
export const cliClientPath = "/oauth/cli";

/**
 * The one redirect the CLI's client is registered with. The CLI listens on 127.0.0.1 at any port
 * and sends `http://127.0.0.1:<port>/callback`: a loopback redirect matches whatever its port.
 */
export const cliRedirectUri = "http://127.0.0.1/callback";

/** What `GET /oauth/cli` answers. */
export const CliClient = z.object({ client_id: z.string().min(1) });
export type CliClient = z.infer<typeof CliClient>;

/**
 * The resource every token for the host's HTTP API is issued for, the CLI's sign-in included. A
 * token for it holds no power a token for /mcp lacks: both reach the same handlers through the
 * same gate.
 */
export const apiResource = (origin: string) => `${origin}/api`;

/**
 * The shape of an access or refresh token the host's OAuth server issues, `<actor>:<grant>:<secret>`,
 * each part bounded. The library builds a storage key from the first two parts without checking
 * their length, and a key past the store's limit throws: a forged bearer must be no credential, a
 * 401, never a 500.
 */
export const delegatedToken = /^act_[a-z2-7]{26}:[\w-]{1,64}:[\w-]{1,256}$/;
