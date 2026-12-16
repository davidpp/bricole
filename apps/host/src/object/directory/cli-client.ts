// The host's own OAuth client for its CLI. One request at a time creates it: the directory hands
// that request a lease, the request creates the client in the OAuth library's store and records its
// ID under the lease, and every other request waits for the ID. A lease older than
// `cliClientLeaseMs` belongs to a creation that was interrupted, and the next request takes it over.

/** How long a creation may hold its lease before the next request takes it over. */
export const cliClientLeaseMs = 60_000;

export const selectCliClient = "SELECT lease, client_id FROM cli_client WHERE id = 1";

/**
 * Binds a new lease, now, and the time before which a lease is stale: takes the lease when no row
 * exists or the row holds only a stale lease. A recorded client is never touched.
 */
export const takeCliClientLease = `INSERT INTO cli_client (id, lease, leased_at) VALUES (1, ?1, ?2)
  ON CONFLICT (id) DO UPDATE SET lease = ?1, leased_at = ?2
    WHERE cli_client.client_id IS NULL AND cli_client.leased_at < ?3`;

/** Binds the client ID, now, and the lease: records the client only under the lease still held. */
export const recordCliClientStatement = `UPDATE cli_client
  SET client_id = ?1, recorded_at = ?2, lease = NULL, leased_at = NULL
  WHERE id = 1 AND client_id IS NULL AND lease = ?3`;

/**
 * What the directory says to a request for the CLI client: its ID once recorded; a lease, which
 * makes this request the one to create it; or that another request holds the lease now.
 */
export type CliClientClaim =
  | { readonly kind: "recorded"; readonly clientId: string }
  | { readonly kind: "lease"; readonly lease: string }
  | { readonly kind: "creating" };

/** The recorded CLI client's ID, or undefined until one is recorded. */
export function cliClient(storage: DurableObjectStorage): string | undefined {
  const id = storage.sql.exec(selectCliClient).toArray()[0]?.["client_id"];
  return typeof id === "string" ? id : undefined;
}

/** The recorded client, or the lease to create it, or that another request is creating it. */
export function claimCliClient(storage: DurableObjectStorage): CliClientClaim {
  const now = Date.now();
  const lease = crypto.randomUUID();
  storage.sql.exec(
    takeCliClientLease,
    lease,
    new Date(now).toISOString(),
    new Date(now - cliClientLeaseMs).toISOString(),
  );
  const row = storage.sql.exec(selectCliClient).toArray()[0];
  const recorded = row?.["client_id"];
  if (typeof recorded === "string") return { kind: "recorded", clientId: recorded };
  return row?.["lease"] === lease ? { kind: "lease", lease } : { kind: "creating" };
}

/**
 * Records `clientId` under `lease` and answers it; undefined when the lease was taken over, after
 * which this request's client is never used.
 */
export function recordCliClient(
  storage: DurableObjectStorage,
  lease: string,
  clientId: string,
): string | undefined {
  storage.sql.exec(recordCliClientStatement, clientId, new Date().toISOString(), lease);
  return cliClient(storage) === clientId ? clientId : undefined;
}
