// What an agent's tool call answers when it is refused: a stable code, a sentence, the op it came
// from, what the document holds there now, and where SKILL.md's references explain it. Nothing in
// the call landed. Codes follow the Claude Docs connector's where the case is the same.

export const refusalCodes = [
  "bad_request",
  "forbidden",
  "unavailable",
  "too_many",
  "too_large",
  "tab_none",
  "block_gone",
  "relative_id",
  "lid_none",
  "id_taken",
  "find_none",
  "crowded",
  "cell_none",
  "merged_table",
  "missing_guard",
  "rev_alone",
  "guard_mismatch",
  "force_over_another",
  "stale_rev",
  "wrong_place",
  "not_text",
  "not_inline",
  "last_block",
  "invalid_doc",
  "exists",
  "request_none",
  "chart_invalid",
  "file_none",
  "suggest_shape",
  "suggestion_pending",
  "suggestion_none",
  "suggestion_changed",
  "typed_in_deleted",
] as const;
export type RefusalCode = (typeof refusalCodes)[number];

export type ToolRefusal = {
  code: RefusalCode;
  message: string;
  /** The op's index in the call, when one op was refused. */
  op?: number;
  /** What stands there now: the block, the table's shape, the matches. */
  data?: Record<string, unknown>;
  /** The section of references/refusals.md that says what to do. */
  see: string;
};

export class Refused extends Error {
  /** The op's index in the call, once the call knows it. */
  op?: number;
  readonly code: RefusalCode;
  readonly data: Record<string, unknown> | undefined;
  constructor(code: RefusalCode, message: string, data?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export const refuse = (
  code: RefusalCode,
  message: string,
  data?: Record<string, unknown>,
): never => {
  throw new Refused(code, message, data);
};

export function refusalOf(error: unknown): ToolRefusal {
  if (!(error instanceof Refused)) throw error;
  const { op } = error;
  return {
    code: error.code,
    message: error.message,
    ...(op === undefined ? {} : { op }),
    ...(error.data === undefined ? {} : { data: error.data }),
    see: `references/refusals.md#${error.code}`,
  };
}
