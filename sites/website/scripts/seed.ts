// The fictional team and what it publishes, for `bun run shots`. Names and figures match
// the page's copy (the hero stage labels and section 5) so the captures and the copy agree. Nothing
// here is anyone's real data.

/** People on the fictional host. Maya is its admin; the others are members or creators. */
export const people = {
  maya: { label: "Maya Chen", hostRole: "admin" },
  lena: { label: "Lena Okafor", hostRole: "member" },
  jonas: { label: "Jonas Weber", hostRole: "creator" },
  priya: { label: "Priya Raman", hostRole: "member" },
} as const;

/**
 * The agents, each a service actor with its own token: the person it works for publishes through
 * it, so the host records which agent published what. The rollout agent runs from CI.
 */
export const agents = {
  chatgpt: { label: "Maya's ChatGPT", hostRole: "creator" },
  claude: { label: "Maya's Claude Code", hostRole: "creator" },
  cursor: { label: "Jonas's Cursor", hostRole: "creator" },
  rollout: { label: "Rollout agent (CI)", hostRole: "creator" },
} as const;

export const briefTitle = "Q4 pricing brief";

/** The passage Lena comments on in revision 3, and its fix in revision 4. */
export const discount = {
  before: "drops the annual discount to 10%",
  after: "keeps the annual discount at 15%",
};

/**
 * The brief's Markdown at revision `n`, 1 to 4: a draft; the options and the next steps; the
 * discount cut to 10%; the fix. Each differs from every other, so revision 4 is a new publish and
 * not a rollback to revision 2.
 */
export function brief(n: 1 | 2 | 3 | 4): string {
  const terms = n === 3 ? discount.before : discount.after;
  const optionA =
    n === 1
      ? "Option A moves the Team plan to $24 a seat."
      : `Option A moves the Team plan to $24 a seat and ${terms}. Churn held flat at that price in last quarter’s test.`;
  // The brief renders CommonMark, which has no tables, so the options are a list.
  const options =
    n === 1
      ? ""
      : `
## Options

- **Option A:** $24 a seat, ${n === 3 ? "10%" : "15%"} annual discount, churn flat.
- **Option B:** $20 a seat plus usage, 10% annual discount, churn up slightly.
`;
  const nextSteps =
    n === 1
      ? ""
      : `
## Next steps

1. Finance confirms the revenue model for both options by December 2.
2. Sales reviews the renewal risk with the five largest Team accounts.
3. The pricing call picks one option${n === 4 ? "; Option A now carries the 15% discount Sales asked for" : ""}.
`;
  return `# ${briefTitle}

Finance + Sales. A decision for the pricing call on December 4. Comment on any passage you disagree with; the brief is revised from the comments before the call.

## Recommendation

${optionA}

Option B holds the seat price and meters usage above the included quota, which Finance prefers and Sales expects to slow renewals.
${options}
## What we measured

- 1,240 Team accounts saw the $24 price in the September test; 38 churned, against 41 in the control group.
- Usage above the quota is concentrated: 9% of accounts would pay 70% of the metered revenue.
- Annual plans are 46% of Team revenue, so the discount moves more than the seat price does.
${nextSteps}`;
}

/** Lena's question on the 10% passage, and the agent's answer once revision 4 is out. */
export const thread = {
  question: "Can we keep the annual discount at 15%? Three of my renewals this month assume it.",
  answer: "Revised. Option A now keeps it at 15%.",
  second:
    "Do we have the churn numbers for annual plans on their own, or only for all Team accounts?",
};

export const boardTitle = "Payments rollout · EU";

/** The board's items; `owner` names one of `people`. */
export const rollout: {
  key: string;
  title: string;
  status: "todo" | "in-progress" | "blocked" | "done";
  owner?: keyof typeof people;
  note?: string;
}[] = [
  {
    key: "germany",
    title: "Germany: SEPA Direct Debit",
    status: "done",
    owner: "lena",
    note: "Live for every account since November 18.",
  },
  { key: "france", title: "France: Cartes Bancaires routing", status: "done", owner: "jonas" },
  {
    key: "netherlands",
    title: "Netherlands: iDEAL at checkout",
    status: "in-progress",
    owner: "priya",
    note: "Ramped to 50% of checkouts; payment errors at 0.2%.",
  },
  { key: "spain", title: "Spain: Bizum wallet", status: "in-progress", owner: "lena" },
  {
    key: "italy",
    title: "Italy: e-invoices through SdI",
    status: "blocked",
    owner: "maya",
    note: "Waiting on the tax adviser's answer on the invoice format.",
  },
  { key: "ireland", title: "Ireland: VAT on annual plans", status: "todo", owner: "jonas" },
  { key: "belgium", title: "Belgium: Bancontact", status: "todo" },
  { key: "austria", title: "Austria: EPS bank transfer", status: "todo" },
];

export const boardComment = {
  item: "italy",
  body: "The adviser answered this morning: the 2025 format is fine. Can we unblock Italy this week?",
};

export const crmTitle = "Partner CRM";

/** The starter's todo list, standing in for a partner pipeline; `done` ones are ticked on the page. */
export const partners: { key: string; title: string; done?: boolean }[] = [
  {
    key: "northwind-renewal",
    title: "Northwind Traders: renewal, €48k, contract out for signature",
  },
  { key: "contoso-pricing", title: "Contoso: send the Q4 price sheet", done: true },
  { key: "fabrikam-sso", title: "Fabrikam: SSO question back to their IT lead" },
  { key: "tailspin-review", title: "Tailspin Toys: book the quarterly review", done: true },
  { key: "wingtip-intro", title: "Wingtip Partners: intro call with their new buyer" },
  { key: "adatum-reseller", title: "A. Datum: reseller terms for the Nordics" },
];

export const crmComment = {
  key: "northwind-renewal",
  body: "Legal wants the data-processing addendum attached before this goes out.",
};

export const mockupTitle = "Refund screen mockup";

/**
 * The mockup's page: the template's own layout and script, with a refund screen in place of its
 * sample. Revision 2 renames the submit button; it is rolled back, so revision 3 is revision 1 again.
 */
export const mockupHtml = (submit: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${mockupTitle}</title>
    <style>
      :root {
        font:
          100%/1.5 system-ui,
          sans-serif;
        color: #17372e;
        background: #f4f9f6;
      }
      main {
        max-width: 40rem;
        margin: 6vh auto;
        padding: 1rem;
      }
      section {
        border: 1px solid #bdd2c7;
        background: white;
        padding: 1rem 1.4rem;
        border-radius: 1rem;
        margin-block: 0.75rem;
      }
      h2 {
        margin: 0.25rem 0;
        font-size: 1.15rem;
      }
      p {
        margin: 0.5rem 0;
      }
      dl {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: 0.35rem 1.5rem;
        margin: 0.5rem 0;
      }
      dt {
        color: #4d6a60;
      }
      dd {
        margin: 0;
      }
      label {
        display: block;
        margin: 0.6rem 0 0.25rem;
        font-weight: 600;
      }
      select,
      textarea {
        width: 100%;
        font: inherit;
        padding: 0.45rem 0.6rem;
        border: 1px solid #bdd2c7;
        border-radius: 0.5rem;
        background: white;
        box-sizing: border-box;
      }
      .actions {
        display: flex;
        gap: 0.6rem;
        justify-content: flex-end;
      }
      button {
        font: inherit;
        padding: 0.5rem 1rem;
        border-radius: 999px;
        border: 1px solid #17372e;
        background: white;
        color: #17372e;
      }
      button.primary {
        background: #17372e;
        color: white;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Refund a payment</h1>
      <section id="payment">
        <h2>Payment</h2>
        <dl>
          <dt>Customer</dt>
          <dd>Northwind Traders</dd>
          <dt>Amount</dt>
          <dd>€1,440.00, Team plan, annual</dd>
          <dt>Method</dt>
          <dd>SEPA Direct Debit, paid November 3</dd>
        </dl>
      </section>
      <section id="refund">
        <h2>Refund</h2>
        <label for="refund-amount">Amount</label>
        <select id="refund-amount" aria-label="Amount">
          <option>Full refund, €1,440.00</option>
          <option>Unused months only, €1,080.00</option>
        </select>
        <label for="refund-reason">Reason</label>
        <select id="refund-reason" aria-label="Reason">
          <option>Duplicate payment</option>
          <option>Plan changed</option>
          <option>Requested by the customer</option>
        </select>
        <label for="refund-note">Note to the customer</label>
        <textarea id="refund-note" rows="3" aria-label="Note to the customer">Your refund is on its way and reaches your bank in 3 to 5 working days.</textarea>
      </section>
      <section id="confirm" class="actions">
        <button id="refund-cancel">Cancel</button>
        <button id="refund-submit" class="primary">${submit}</button>
      </section>
    </main>
    <script type="module" src="./src/main.ts"></script>
  </body>
</html>
`;

export const mockupSubmit = { first: "Refund €1,440.00", renamed: "Issue refund" };

export const mockupComment = {
  id: "refund-reason",
  label: "Refund · Reason",
  body: "Support needs a “Charged twice by the bank” reason here; it is a third of SEPA refunds.",
};
