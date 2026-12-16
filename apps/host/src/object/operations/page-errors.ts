import type { PageErrorReport, Result } from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { limitsOf } from "../../domain/limits";
import { insertLogs } from "../storage/log-write";
import { roleOf } from "./stored";
import { headBindings, readArtifactHead } from "./stored-bundles";

// A page's uncaught errors in the artifact's log, beside what the runtime captured of the
// server code (logs.ts), for whoever may read the logs.

export type ReportPageErrorResult = Result<
  null,
  Denied | { readonly error: "invalid-request"; readonly message: string }
>;

/**
 * A page's uncaught error, reported by the browser SDK on the viewer's artifact session: anyone who
 * may view the artifact may add one, marked as the page's and kept apart from what the server
 * logged (log-write.ts).
 */
export async function reportPageError(
  context: ObjectContext,
  caller: ActorCaller,
  report: PageErrorReport,
): Promise<ReportPageErrorResult> {
  const { sql } = context.storage;
  const decision = decideArtifact(
    "artifact.read",
    roleOf(sql, caller),
    caller.credential,
    headBindings(sql),
  );
  if (!decision.ok) return decision;
  const head = readArtifactHead(sql);
  if (head === undefined || report.revision > head.head)
    return {
      ok: false,
      error: {
        error: "invalid-request",
        message: `This artifact has no revision ${report.revision}. Report the revision the page was loaded from.`,
      },
    };
  // As a browser's console words it: "Uncaught TypeError: …", "Unhandled rejection: …".
  const said = report.kind === "error" ? "Uncaught " : "Unhandled rejection: ";
  const where = report.path === undefined ? "" : ` (on ${report.path})`;
  const stack = report.stack === undefined ? "" : `\n${report.stack}`;
  insertLogs(
    sql,
    [
      {
        at: new Date().toISOString(),
        level: "error",
        message: `${said}${report.message}${where}${stack}`,
        page: { revision: report.revision },
      },
    ],
    Date.now(),
    limitsOf(context.env).retention,
  );
  return { ok: true, value: null };
}
