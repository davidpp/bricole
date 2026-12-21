import { second } from "@bricole/protocol/constants";
import { z } from "zod";

const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const prefix = "_bricole.";

// Keep operator input, the Google hd claim and the DNS question in the same namespace.
// Accept ASCII labels only, without URL syntax, wildcards or Unicode case folding.
export const companyDomain = z
  .string()
  .max(253 - prefix.length)
  .refine(
    (domain) =>
      domain.includes(".") &&
      domain.split(".").every((part) => label.test(part)) &&
      /[a-z]$/i.test(domain),
  )
  .toLowerCase();

export function recordName(domain: string): string {
  return prefix + domain;
}

const answer = z.object({
  Status: z.number(),
  TC: z.boolean(),
  Question: z.array(z.object({ name: z.string(), type: z.number() })).length(1),
  Answer: z.array(z.object({ name: z.string(), type: z.number(), data: z.string() })).optional(),
});

const txt = 16;

/** Only a complete TXT record at the challenged name counts, not an alias or a substring. */
export async function checkTxt(
  domain: string,
  value: string,
): Promise<"match" | "missing" | "unavailable"> {
  const name = recordName(companyDomain.parse(domain));
  const url = new URL("https://cloudflare-dns.com/dns-query");
  url.searchParams.set("name", name);
  url.searchParams.set("type", "TXT");
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/dns-json" },
      redirect: "manual",
      signal: AbortSignal.timeout(5 * second),
    });
    if (!response.ok) return "unavailable";
    const result = answer.safeParse(await response.json());
    if (!result.success || result.data.TC) return "unavailable";
    const { Status, Question, Answer } = result.data;
    const same = (owner: string) => owner.toLowerCase().replace(/\.$/, "") === name;
    const question = Question[0];
    if (!question || question.type !== txt || !same(question.name)) return "unavailable";
    if (Status === 3) return "missing";
    if (Status !== 0) return "unavailable";
    return Answer?.some(
      (record) => record.type === txt && same(record.name) && record.data === '"' + value + '"',
    )
      ? "match"
      : "missing";
  } catch {
    return "unavailable";
  }
}
