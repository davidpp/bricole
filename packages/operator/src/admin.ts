// `admin`: the break-glass commands over the host's /admin/ routes.
// The operator token is read from OPERATOR_TOKEN only, after the command line, so a typo is
// reported as a typo. The host is the operator file's.
import type { Admin } from "./args";
import { adminProgram, devAdminWrapper, failure, pasted, usageError } from "./program";

type Call = {
  readonly path: string;
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly body?: unknown;
};

/** The route and body each command calls. */
export function callFor(admin: Admin): Call {
  switch (admin.command) {
    case "actor list":
      return { path: "/admin/actors", method: "GET" };
    case "actor add":
      return {
        path: "/admin/actors",
        method: "POST",
        body: { label: admin.label, canCreate: admin.canCreate },
      };
    case "role":
      return {
        path: `/admin/actors/${admin.actor}/role`,
        method: "PUT",
        body: { role: admin.role },
      };
    case "token":
      return { path: `/admin/actors/${admin.actor}/tokens`, method: "POST", body: {} };
    case "connections":
      return { path: `/admin/actors/${admin.actor}/connections`, method: "GET" };
    case "revoke":
      return {
        path:
          admin.connection === undefined
            ? `/admin/actors/${admin.actor}/connections`
            : `/admin/actors/${admin.actor}/connections/${admin.connection}`,
        method: "DELETE",
      };
    case "disable":
    case "enable":
      return { path: `/admin/actors/${admin.actor}/${admin.command}`, method: "POST" };
  }
}

export function operatorToken(env: Record<string, string | undefined> = process.env): string {
  const token = env["OPERATOR_TOKEN"];
  if (token === undefined || token === "")
    throw usageError(
      "OPERATOR_TOKEN is not set; admin reads the operator token from the environment only.",
      "read -rs OPERATOR_TOKEN && export OPERATOR_TOKEN",
    );
  return token;
}

/** What the host said, as one sentence: its own message when it sent one. */
function refusal(status: number, answer: unknown): string {
  const message =
    typeof answer === "object" && answer !== null && "message" in answer
      ? String((answer as { message: unknown }).message)
      : undefined;
  return message === undefined ? `HTTP ${status}` : message;
}

/** A host on this machine: the only one the token may reach over http, or past a self-signed certificate. */
export const isLoopback = (host: URL) => ["localhost", "127.0.0.1"].includes(host.hostname);

/** Wrangler's local certificate is self-signed, so its check is skipped for a loopback https host only. */
const selfSigned = (host: URL) => host.protocol === "https:" && isLoopback(host);

const healthz = (host: URL) =>
  `curl ${selfSigned(host) ? "-k " : ""}${new URL("/healthz", host).href}`;

/**
 * What to run when the host did not answer. `bun run admin` with no BRICOLE_URL tried the local
 * Worker over https, as the demo serves it; plain `bun run dev` serves http, so name that form.
 */
function unreachableFix(host: URL): string {
  if (devAdminWrapper && !process.env["BRICOLE_URL"])
    return [
      "BRICOLE_URL=http://localhost:8787 bun run admin",
      ...process.argv.slice(3).map((word) => pasted(word)),
    ].join(" ");
  return healthz(host);
}

/** Runs one command against `host` and answers the host's JSON. */
export async function runAdmin(admin: Admin, host: URL, token: string): Promise<unknown> {
  const { path, method, body } = callFor(admin);
  const url = new URL(path, host);
  let response: Response;
  try {
    response = await fetch(url, {
      // Bun's request trace includes credential headers in full.
      verbose: false,
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // The token goes to this host alone: a redirect is reported, never followed.
      redirect: "manual",
      ...(selfSigned(host) ? { tls: { rejectUnauthorized: false } } : {}),
    });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const why =
      code === "ENOTFOUND"
        ? `${host.hostname} has no DNS record`
        : code === "ECONNREFUSED" || code === "ConnectionRefused"
          ? "nothing answered there"
          : "the connection failed";
    throw failure(`Could not reach ${host.origin}: ${why}.`, unreachableFix(host));
  }
  if (response.status >= 300 && response.status < 400)
    throw failure(
      `${host.origin} answered ${method} ${path} with a redirect (HTTP ${response.status}), which admin never follows with the operator token; name the host it means.`,
      healthz(host),
    );
  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    throw failure(
      `${host.origin} answered ${method} ${path} with HTTP ${response.status} and no JSON; is it a Bricole host?`,
      healthz(host),
    );
  }
  if (response.ok) return answer;
  if (response.status === 401)
    throw failure(
      `${host.origin} refused this OPERATOR_TOKEN; set the one deploy --new printed for this host.`,
      "read -rs OPERATOR_TOKEN && export OPERATOR_TOKEN",
    );
  const said = refusal(response.status, answer);
  throw failure(
    `${host.origin} refused admin ${admin.command}: ${said}`,
    admin.command === "actor list" ? undefined : `${adminProgram} actor list`,
  );
}
