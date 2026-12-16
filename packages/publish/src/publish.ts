// The publish and rollback workflows: build a manifest from a folder and a bricole.json, then
// create, upload what is missing, publish and roll back over the public HTTP operations. A folder
// remembers the artifact it publishes to in ./.bricole/artifact.json.
import {
  ArtifactId,
  Digest,
  errorRegistry,
  exceededLimit,
  serverCodeExceeded,
  manifestIssues,
  MintedPublishCredential,
  Revision,
  Title,
  maxTitleChars,
  type ArtifactRevision,
  type InlineContent,
  type PublishAnswer,
} from "@bricole/protocol";
import type { Limits } from "@bricole/protocol/limits";
import type { Values } from "./args";
import { host, mayHaveRun, Refused, type Host, type LoggedRequest } from "./client";
import { credentialFromEnvironment, hostFromEnvironment, requireHttps } from "./environment";
import { CliError, pasted, program, shown, usageError } from "./errors";
import { decide, newerSentence, oneLine } from "./guard";
import { fixedCredential } from "./sign-in";
import {
  checkHost,
  claimLink,
  linkPath,
  readLink,
  removeLink,
  target,
  writeLink,
  type Link,
} from "./link";
import { buildBundle, type Bundle } from "./manifest";

/**
 * What a workflow takes from the run that started it: the requests it logs, the reader's command
 * for a Try line that only repeats it, and how the run words a failure.
 */
export type Invocation = {
  readonly log: LoggedRequest[];
  readonly again: string;
  readonly asCliError: (error: unknown) => CliError;
};

const MissingContent = errorRegistry["missing-content"].fields;

type Outcome = {
  readonly answer: ArtifactRevision | PublishAnswer;
  readonly uploaded: number;
};

/**
 * Publishes against `expected`, and while the host answers missing-content, uploads those digests
 * and sends the same publish again. Returns the answer and how many files it uploaded.
 */
async function publishLoop(
  api: Host,
  artifact: ArtifactId,
  expected: PublishAnswer["revision"],
  request: Parameters<Host["publish"]>[2],
  bundle: Bundle | undefined,
): Promise<Outcome> {
  let uploaded = 0;
  for (let round = 0; ; round++) {
    try {
      return { answer: await api.publish(artifact, expected, request), uploaded };
    } catch (error) {
      if (!(error instanceof Refused) || error.body.error !== "missing-content" || round > 1)
        throw error;
      const { missing } = MissingContent.parse(error.body);
      for (const raw of missing) {
        const digest = Digest.parse(raw);
        const read = bundle?.bytes.get(digest);
        if (read === undefined)
          throw new CliError(`The host asks for ${digest}, which is not in the folder.`, {
            code: "missing-content",
            try: `${program} publish --help`,
            exit: 1,
          });
        if (await api.upload(artifact, digest, await read())) uploaded++;
      }
    }
  }
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Every file's bytes, keyed by digest: text as utf8, anything else as base64. */
async function inline(bundle: Bundle): Promise<InlineContent> {
  const content: InlineContent = {};
  for (const [digest, read] of bundle.bytes) {
    const bytes = await read();
    try {
      content[digest] = { utf8: utf8.decode(bytes) };
    } catch {
      content[digest] = { base64: Buffer.from(bytes).toString("base64") };
    }
  }
  return content;
}

/**
 * The publish limits of the host `api` speaks to, once the bundle is within them. Only a bundle
 * for a new artifact is judged here: for one that exists, the host's verdict depends on what the
 * artifact already stores and whether this is a rollback, and it comes before any upload.
 */
async function within(api: Host, bundle: Bundle, origin: string): Promise<Limits["publish"]> {
  const limits = await api.limits();
  const exceeded = exceededLimit(bundle.manifest, limits) ?? serverCodeExceeded(bundle.manifest);
  if (exceeded !== undefined)
    throw new CliError(`${exceeded} That is ${origin}'s limit, so nothing was created.`, {
      code: "too-large",
      try: `${program} publish --help`,
      exit: 1,
    });
  return limits;
}

/**
 * Creates the artifact for a publish: in one request when the bundle may be created as it is,
 * else empty and then published, the host's `inlineBytes` deciding which. `created` runs as soon as the host names the artifact, before any
 * upload. A retry with the same `requestKey` after a lost answer gets the same artifact.
 */
async function create(
  api: Host,
  title: string,
  bundle: Bundle,
  requestKey: string,
  inlineBytes: number,
  created: (id: ArtifactId, revision: Revision, uploadsFollow: boolean) => Promise<void>,
): Promise<Outcome> {
  const { manifest: files } = bundle;
  const size = files.files.reduce((total, file) => total + file.size, 0);
  if (manifestIssues(files, "create").length === 0 && size <= inlineBytes) {
    const answer = await api.create({
      title,
      manifest: files,
      content: await inline(bundle),
      requestKey,
    });
    await created(answer.id, answer.revision, false);
    return { answer, uploaded: 0 };
  }
  // Uploads need an artifact to belong to, and a create provisions nothing: create it empty.
  const empty = await api.create({ title, requestKey });
  await created(empty.id, empty.revision, true);
  return publishLoop(api, empty.id, empty.revision, { manifest: files }, bundle);
}

/** A revision as typed: a whole number from 1, or a usage error naming what was typed. */
function parseRevision(raw: string, fix: string): Revision {
  const parsed = /^[1-9]\d*$/.test(raw) ? Revision.safeParse(Number(raw)) : undefined;
  if (parsed?.success !== true)
    throw usageError(`"${shown(raw)}" is not a revision: revisions are whole numbers from 1.`, fix);
  return parsed.data;
}

const text = (value: Values[string]) => (typeof value === "string" ? value : undefined);

/** --artifact as typed, checked; undefined when it was not given. */
function artifactFlag(values: Values): ArtifactId | undefined {
  const raw = text(values["artifact"]);
  if (raw === undefined) return undefined;
  const parsed = ArtifactId.safeParse(raw);
  if (!parsed.success)
    throw usageError(
      `"${shown(raw)}" is not an artifact ID, which looks like art_ and 26 letters and digits.`,
      `${program} call list_artifacts --relation owned`,
    );
  return parsed.data;
}

/** What a publish reads from the folder, as the commands that resume it repeat it. */
type Source = { readonly dir: string; readonly config: string };

/**
 * `${program} publish` with the folder and --config as they were given, then `flags`. Built from the
 * parsed inputs, never from the raw arguments, so a value passed by mistake is not printed back.
 */
function publishLine(source: Source, ...flags: string[]): string {
  return [
    `${program} publish`,
    ...(source.dir === "dist" ? [] : [pasted(source.dir)]),
    ...(source.config === "bricole.json" ? [] : ["--config", pasted(source.config)]),
    ...flags,
  ].join(" ");
}

const missingTitle = "A new artifact needs a title: pass it with --title.";

/**
 * What a create needs: the title, from --title, and the bundle. Both are read before either is
 * refused, so a first publish missing its title and its bricole.json, or the file's entry, hears of
 * both at once. There is no prompt: a harness that gives the command a terminal would wait on it, so
 * a missing title is a usage error naming the flag. The title is the reader's to choose, so the Try
 * line is the help, never a placeholder.
 */
async function forCreate(
  title: string | undefined,
  source: Source,
): Promise<{ name: string; bundle: Bundle }> {
  let bundle: Bundle;
  try {
    bundle = await buildBundle(source.config, source.dir);
  } catch (error) {
    if (title === undefined && error instanceof CliError) {
      // A bad bricole.json joins the title's refusal: both are exit 2, with nothing read or written.
      // A failed build, exit 1, is left for after the title is given.
      if (error.failure.exit === 2)
        throw new CliError(`${error.message} ${missingTitle}`, error.failure, error.quotes);
      throw usageError(missingTitle, `${program} publish --help`);
    }
    throw error;
  }
  if (title === undefined) throw usageError(missingTitle, `${program} publish --help`);
  if (!Title.safeParse(title).success)
    throw usageError(
      `"${shown(title)}" is not a title: give 1 to ${maxTitleChars} characters of text with --title.`,
      null,
    );
  return { name: title, bundle };
}

/**
 * The mint answer piped to stdin, for `artifact` only. A refusal never quotes what
 * arrived, since it holds the credential.
 */
async function mintedFromStdin(artifact: ArtifactId): Promise<MintedPublishCredential> {
  let minted: MintedPublishCredential;
  try {
    minted = MintedPublishCredential.parse(JSON.parse(await Bun.stdin.text()));
  } catch {
    throw usageError(
      "--credential-stdin reads mint_publish_credential's whole answer as one JSON line: {credential, expiresAt, artifact, revision}.",
      `${program} publish --help`,
    );
  }
  if (minted.artifact !== artifact)
    throw new CliError(
      `The credential on stdin publishes ${minted.artifact}, not ${artifact}. Mint one for ${artifact} with mint_publish_credential.`,
      { code: "wrong-credential", try: `${program} publish --help`, exit: 1, artifact },
    );
  if (Date.parse(minted.expiresAt) <= Date.now())
    throw new CliError(
      `The credential on stdin expired at ${minted.expiresAt}. Mint another with mint_publish_credential.`,
      { code: "expired-credential", try: `${program} publish --help`, exit: 1, artifact },
    );
  return minted;
}

/** What a publish or a rollback printed: a sentence, or under --json today's fields. */
type Published = Outcome & { readonly linked: boolean; readonly rolledBackTo?: number };

function describe(
  { answer, uploaded, linked, rolledBackTo }: Published,
  json: boolean,
  requests: readonly LoggedRequest[],
): string {
  const migrations = "migrations" in answer ? answer.migrations : undefined;
  if (json)
    return JSON.stringify({
      artifact: answer.id,
      revision: answer.revision,
      url: answer.url,
      ...("rollbackOf" in answer && answer.rollbackOf !== undefined
        ? {
            rollbackOf: answer.rollbackOf,
            // A publish, not a rollback, whose files the host recognised as that revision's.
            ...(rolledBackTo === undefined ? { sameFilesAs: answer.rollbackOf } : {}),
          }
        : {}),
      uploaded,
      ...(migrations === undefined ? {} : { migrations }),
      requests,
    });
  const lines =
    rolledBackTo === undefined
      ? [
          `Published "${oneLine(answer.title)}", revision ${answer.revision}${
            // The host recognised the files as an earlier revision's.
            "rollbackOf" in answer && answer.rollbackOf !== undefined
              ? ` (the same files as revision ${answer.rollbackOf})`
              : ""
          }.`,
          `  ${answer.url}`,
        ]
      : [`Rolled back to revision ${rolledBackTo}, published as revision ${answer.revision}.`];
  if (linked) lines.push(`Linked this folder to it in ${linkPath}.`);
  const applied = migrations?.applied.map((file) => file.name) ?? [];
  if (applied.length > 0) lines.push(`Applied migrations: ${applied.join(", ")}.`);
  const ahead = migrations?.ahead.map((file) => file.name) ?? [];
  if (ahead.length > 0)
    lines.push(`The database keeps migrations this revision does not list: ${ahead.join(", ")}.`);
  return lines.join("\n");
}

/** The artifact a create refused as a repeat of an earlier one: same key, different request. */
function repeatedKey(error: unknown): ArtifactId | undefined {
  if (!(error instanceof Refused) || error.body.error !== "invalid-request") return undefined;
  const issues = (error.body as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return undefined;
  for (const issue of issues as { path?: unknown; message?: unknown }[]) {
    if (issue.path !== "requestKey" || typeof issue.message !== "string") continue;
    const id = ArtifactId.safeParse(/art_[a-z2-7]{26}/.exec(issue.message)?.[0]);
    if (id.success) return id.data;
  }
  return undefined;
}

/** The same failure with another sentence after it, another command to try, and the artifact. */
function resumable(
  failure: CliError,
  sentence: string,
  fix: string,
  artifact?: ArtifactId,
): CliError {
  // A host's sentence stays marked as one, so the printer still masks it.
  return new CliError(
    `${failure.message} ${sentence}`,
    { ...failure.failure, try: fix, ...(artifact === undefined ? {} : { artifact }) },
    failure.quotes,
  );
}

/**
 * A publish refused because someone published after the revision it was sent against. Nothing was
 * replaced, and the author is sent to read what changed first. `over` is the command that goes
 * over the newer revision, `--replace <n>` for a publish and the same rollback for a rollback, so
 * the Try line never publishes over a head nobody has seen. With a minted credential the head
 * cannot be read here, and the credential expects the old revision, so a new one is needed.
 */
async function stale(
  error: unknown,
  artifact: ArtifactId,
  expected: number,
  api: Host | undefined,
  over?: {
    readonly verb: "publish" | "roll back";
    readonly command: (current: Revision) => string;
    readonly origin: URL;
  },
): Promise<unknown> {
  if (!(error instanceof Refused) || error.body.error !== "stale-revision") return error;
  const current = Revision.parse(
    Number((error.body as { currentRevision?: unknown }).currentRevision),
  );
  const said = `Revision ${current} of ${artifact} was published after revision ${expected}, which this publish was sent against, so nothing was replaced.`;
  const fields = { status: error.status, currentRevision: current };
  if (api === undefined || over === undefined)
    return new CliError(
      `${said} Read revision ${current} with read_artifact, bring its changes into this folder, then mint a new credential: this one publishes only over revision ${expected}.`,
      { code: "stale-revision", try: `${program} publish --help`, exit: 1, artifact, fields },
    );
  // The artifact's page is /a/<id> on the host: named without a read, which may fail too.
  const page = revisionPage(new URL(`/a/${artifact}`, over.origin).href, current);
  return new CliError(
    `${said} Read revision ${current} at ${page}, then ${over.verb} over it if you still mean to.`,
    {
      code: "stale-revision",
      try: over.command(current),
      exit: 1,
      artifact,
      fields: { ...fields, url: page },
    },
  );
}

/** A revision's page, where the author looks at what it changed. */
const revisionPage = (url: string, revision: number) =>
  new URL(`revisions/${revision}`, url.endsWith("/") ? url : `${url}/`).href;

/** The revision a publish may replace, and where that number came from (./guard). */
type Held = {
  readonly revision: Revision;
  readonly since: "link" | "replace" | "read" | "created";
};

/** A create's revision: the one a two-step first publish goes over. */
const first = Revision.parse(1);

/**
 * A publish stopped because the head is newer than the revision it may replace: someone published
 * since. It names who and when, sends the author to the page, and gives the command that
 * publishes over that head, which still refuses a revision that lands after it.
 */
async function newer(
  api: Host,
  artifact: ArtifactId,
  head: ArtifactRevision,
  held: Held,
  override: string,
  refused?: Refused,
): Promise<CliError> {
  const page = revisionPage(head.url, head.revision);
  // Whether the caller published it, from another folder or by a rollback: one more read, on this
  // refusal only. Unknown, it is told as anyone's.
  const mine = await api
    .actor(artifact)
    .then((actor) => actor === head.author.id)
    .catch(() => false);
  const sentence = newerSentence(head, held.revision, held.since, override, Date.now(), page, mine);
  return new CliError(sentence, {
    // A race the host refused keeps its code and status, which agents already know.
    code: refused === undefined ? "newer-revision" : "stale-revision",
    try: override,
    exit: 1,
    artifact,
    fields: {
      url: page,
      ...(refused === undefined ? {} : { status: refused.status }),
      currentRevision: head.revision,
      expectedRevision: held.revision,
      publishedBy: head.author,
      ...(head.via === undefined ? {} : { via: head.via }),
      publishedAt: head.createdAt,
      replace: override,
    },
  });
}

export async function publish(
  values: Values,
  folder: string | undefined,
  json: boolean,
  invocation: Invocation,
): Promise<string> {
  const { log, again, asCliError } = invocation;
  const source: Source = {
    dir: folder ?? "dist",
    config: text(values["config"]) ?? "bricole.json",
  };
  const title = text(values["title"]);
  const fresh = values["new"] === true;
  const minted = values["credential-stdin"] === true;
  const given = artifactFlag(values);
  const replacing = text(values["replace"]);
  const replace =
    replacing === undefined ? undefined : parseRevision(replacing, `${program} publish --help`);
  if (fresh && given !== undefined)
    throw usageError(
      "--new creates an artifact and --artifact publishes to one, so give one or the other.",
      `${program} publish --help`,
    );
  if (fresh && minted)
    throw usageError(
      "A minted credential publishes one existing artifact and cannot create one, so --new and --credential-stdin do not mix.",
      `${program} publish --help`,
    );
  if (replace !== undefined && fresh)
    throw usageError(
      title === undefined
        ? "--new creates an artifact, so there is no revision for --replace to publish over: drop --replace and pass a title with --title."
        : "--new creates an artifact, so there is no revision for --replace to publish over.",
      title === undefined ? null : publishLine(source, "--new --title", pasted(title)),
    );
  if (replace !== undefined && minted)
    throw usageError(
      "A minted credential publishes over the revision it was minted for, so it takes no --replace.",
      `${program} publish --help`,
    );
  if (title !== undefined && !Title.safeParse(title).success)
    throw usageError(
      `"${shown(title)}" is not a title: give 1 to ${maxTitleChars} characters of text.`,
      `${program} publish --help`,
    );
  const base = hostFromEnvironment();
  const request = (bundle: Bundle) => ({
    manifest: bundle.manifest,
    ...(title === undefined ? {} : { title }),
  });

  if (minted) {
    requireHttps(base, "credential");
    // The credential may call only upload and publish on its artifact, so the head comes from the
    // mint and the bundle is never created here. Typed at a terminal, it would echo: piped only.
    let artifact = given;
    if (artifact === undefined) {
      const link = await readLink();
      if (link === undefined || !("artifact" in link))
        throw usageError(
          "A minted credential publishes one existing artifact: pass the artifact's ID with --artifact, or run this in the folder linked to it.",
          null,
        );
      checkHost(link, base);
      artifact = link.artifact;
    }
    if (process.stdin.isTTY)
      throw usageError(
        "--credential-stdin reads mint_publish_credential's answer from a pipe or a redirected file, not a terminal.",
        `${program} publish --help`,
      );
    const credential = await mintedFromStdin(artifact);
    const bundle = await buildBundle(source.config, source.dir);
    const api = host(base, fixedCredential(credential.credential), log, again);
    try {
      const outcome = await publishLoop(
        api,
        artifact,
        credential.revision,
        request(bundle),
        bundle,
      );
      return describe({ ...outcome, linked: false }, json, log);
    } catch (error) {
      throw await stale(error, artifact, credential.revision, undefined);
    }
  }

  const api = host(base, await credentialFromEnvironment(base, again), log, again);
  /** --title as given, so a command bricole suggests keeps a rename the author asked for. */
  const titled = title === undefined ? [] : ["--title", pasted(title)];
  /**
   * The command that publishes over exactly `revision`: of `artifact` named with --artifact, or,
   * without one, of the folder's linked artifact. It keeps --title when it was given.
   */
  const override = (revision: number, artifact: ArtifactId | undefined) =>
    publishLine(
      source,
      ...(artifact === undefined ? [] : ["--artifact", artifact]),
      ...titled,
      "--replace",
      String(revision),
    );
  /**
   * A publish the host refused as stale: someone published between the head read and the
   * publish. Told as the guard tells it, from a fresh read, with the same flag to publish over it.
   */
  const lost = async (error: unknown, artifact: ArtifactId, held: Held, linked: boolean) => {
    if (!(error instanceof Refused) || error.body.error !== "stale-revision") return error;
    const head = await api.read(artifact).catch(() => undefined);
    if (head === undefined)
      return stale(error, artifact, held.revision, api, {
        verb: "publish",
        command: (current) => override(current, linked ? undefined : artifact),
        origin: base,
      });
    return newer(
      api,
      artifact,
      head,
      held,
      override(head.revision, linked ? undefined : artifact),
      error,
    );
  };
  /**
   * Publishes over the head read now, unless it is not `held`, the revision this publish may
   * replace. Without one (--artifact alone) it publishes over whatever the head is. `pin` runs
   * once the head is known and before anything is sent: a link with no revision saves it there.
   */
  const onto = async (
    artifact: ArtifactId,
    held: Held | undefined,
    bundle: Bundle,
    linked: boolean,
    pin?: (head: ArtifactRevision) => Promise<void>,
  ) => {
    const head = await api.read(artifact);
    const fix = override(head.revision, linked ? undefined : artifact);
    const verdict = decide(head.revision, held?.revision);
    if (!verdict.ok && held !== undefined) {
      if (verdict.reason === "newer") throw await newer(api, artifact, head, held, fix);
      // Past the head: a --replace typo, or a link from a host since restored to an earlier
      // state. Either way the head is a revision the author has not seen from here.
      const page = revisionPage(head.url, head.revision);
      throw new CliError(
        held.since === "replace"
          ? `There is no revision ${held.revision} to replace: the newest is revision ${head.revision}, at ${page}.`
          : `This folder last published revision ${held.revision}, but the newest is revision ${head.revision}, so the host has lost revisions since. Read revision ${head.revision} at ${page}, then publish over it.`,
        {
          code: held.since === "replace" ? "unknown-revision" : "link-ahead",
          try: fix,
          exit: 1,
          artifact,
          fields: {
            url: page,
            currentRevision: head.revision,
            expectedRevision: held.revision,
            replace: fix,
          },
        },
      );
    }
    await pin?.(head);
    try {
      return await publishLoop(api, artifact, head.revision, request(bundle), bundle);
    } catch (error) {
      throw await lost(error, artifact, { revision: head.revision, since: "read" }, linked);
    }
  };
  /**
   * Records the revision this folder just published in the link. The publish has happened, so a
   * file that cannot be written is reported, not failed: the next publish will ask for --replace.
   */
  const record = (artifact: ArtifactId, revision: Revision) =>
    writeLink({ host: base.origin, artifact, revision }).catch((error: unknown) =>
      console.error(
        `Published revision ${revision}, but could not record it in ${linkPath}: ${reason(error)}. The next publish from this folder will stop and ask for --replace ${revision}.`,
      ),
    );
  const replaced =
    replace === undefined ? undefined : ({ revision: replace, since: "replace" } as const);

  if (given !== undefined)
    return describe(
      {
        ...(await onto(given, replaced, await buildBundle(source.config, source.dir), false)),
        linked: false,
      },
      json,
      log,
    );

  if (fresh) {
    const { name, bundle } = await forCreate(title, source);
    const { inlineBytes } = await within(api, bundle, base.origin);
    let made: ArtifactId | undefined;
    try {
      const outcome = await create(
        api,
        name,
        bundle,
        crypto.randomUUID(),
        inlineBytes,
        async (id, _, uploads) => {
          made = id;
          if (uploads) console.error(`Created ${id}.`);
        },
      );
      return describe({ ...outcome, linked: false }, json, log);
    } catch (error) {
      if (made !== undefined) {
        // Uploads after an empty create go over its revision 1. Someone who published first is
        // named with the command that publishes over them; otherwise the retry is pinned to 1.
        const refused = await lost(error, made, { revision: first, since: "created" }, false);
        if (refused !== error) throw refused;
        throw resumable(
          asCliError(error),
          `${made} was created; publish to it to finish.`,
          override(1, made),
          made,
        );
      }
      if (!mayHaveRun(error)) throw error;
      throw resumable(
        asCliError(error),
        "The create may have reached the host; if it did, the new artifact is in your list.",
        `${program} call list_artifacts --relation owned`,
      );
    }
  }

  const link = await readLink();
  if (link !== undefined) checkHost(link, base);
  if (link !== undefined && "artifact" in link) {
    const held: Held | undefined =
      replaced ??
      (link.revision === undefined ? undefined : { revision: link.revision, since: "link" });
    // A link from before revisions were recorded publishes over the head once, as it always did,
    // but saves that head first: if it cannot, a later publish could not tell whose head it is.
    const baseline =
      held !== undefined
        ? undefined
        : (head: ArtifactRevision) =>
            writeLink({
              host: base.origin,
              artifact: link.artifact,
              revision: head.revision,
            }).catch((error: unknown) => {
              const page = revisionPage(head.url, head.revision);
              throw new CliError(
                `This folder's link does not record which revision it last published, and ${linkPath} cannot be updated to record it (${reason(error)}), so nothing was published. Read revision ${head.revision} at ${page}, then publish over it.`,
                {
                  code: "link-unwritable",
                  try: override(head.revision, undefined),
                  exit: 1,
                  artifact: link.artifact,
                  fields: {
                    url: page,
                    currentRevision: head.revision,
                    replace: override(head.revision, undefined),
                  },
                },
              );
            });
    const outcome = await onto(
      link.artifact,
      held,
      await buildBundle(source.config, source.dir),
      true,
      baseline,
    );
    await record(link.artifact, outcome.answer.revision);
    return describe({ ...outcome, linked: false }, json, log);
  }
  if (replace !== undefined)
    throw usageError(
      link === undefined
        ? "--replace names a revision to publish over, and this folder has no artifact yet: publish without it, passing a title with --title."
        : "--replace names a revision to publish over, and this folder's first publish has not finished.",
      link === undefined ? null : publishLine(source),
    );

  // The folder's first publish. The key is written before the create, so a retry after a lost
  // answer sends it again and the host answers with the same artifact. Only one process claims
  // the key: a second first publish started at the same moment stops instead of creating.
  const { name, bundle } = await forCreate(title, source);
  // Judged before the link is claimed, so a refused bundle leaves the folder as it was. A pending
  // request key may name a create that committed with its answer lost: the host answers that
  // artifact again whatever its limits are now, so that bundle is left to the host to judge.
  const { inlineBytes } =
    link === undefined ? await within(api, bundle, base.origin) : await api.limits();
  let pending: Link | undefined = link;
  if (pending === undefined) {
    pending = { host: base.origin, requestKey: crypto.randomUUID() };
    const claimed = await claimLink(pending).catch((error: unknown) => {
      throw new CliError(`Could not write ${linkPath}: ${reason(error)}.`, {
        code: "link-unwritable",
        try: publishLine(source, "--new --title", pasted(name)),
        exit: 1,
      });
    });
    if (!claimed)
      throw new CliError(
        "Another publish from this folder started its first publish at the same moment, so this one stopped rather than create a second artifact. When it finishes, publish again.",
        { code: "publish-running", try: publishLine(source, ...titled), exit: 1 },
      );
  }
  const remember = async (id: ArtifactId, revision: Revision) =>
    writeLink({ host: base.origin, artifact: id, revision }).catch((error: unknown) => {
      throw new CliError(
        `Created ${id}, but could not record it in ${linkPath}: ${reason(error)}.`,
        {
          code: "link-unwritable",
          try: override(revision, id),
          exit: 1,
          artifact: id,
        },
      );
    });
  let made: ArtifactId | undefined;
  try {
    const outcome = await create(
      api,
      name,
      bundle,
      "requestKey" in pending ? pending.requestKey : crypto.randomUUID(),
      inlineBytes,
      async (id, revision, uploads) => {
        made = id;
        await remember(id, revision);
        if (uploads) console.error(`Created ${id}.`);
      },
    );
    if (made !== undefined && outcome.answer.revision !== 1)
      await record(made, outcome.answer.revision);
    return describe({ ...outcome, linked: true }, json, log);
  } catch (error) {
    if (made !== undefined) {
      if (error instanceof CliError && error.failure.code === "link-unwritable") throw error;
      // Uploads after an empty create go over its revision 1; another publish got there first.
      const refused = await lost(error, made, { revision: first, since: "link" }, true);
      if (refused !== error) throw refused;
      throw resumable(
        asCliError(error),
        `${made} was created; publish again to finish.`,
        publishLine(source, ...titled),
        made,
      );
    }
    // The earlier attempt's create reached the host, and this one differs from it (a new build
    // or title): that artifact is this folder's. Its only revision is the create's, revision 1,
    // so this publish goes over revision 1 alone; if anyone published since, it stops.
    const earlier = repeatedKey(error);
    if (earlier !== undefined) {
      await remember(earlier, first);
      console.error(`Resuming ${earlier}, which an earlier publish from this folder created.`);
      const outcome = await onto(earlier, { revision: first, since: "link" }, bundle, true);
      await record(earlier, outcome.answer.revision);
      return describe({ ...outcome, linked: true }, json, log);
    }
    // When the create certainly made nothing (a refusal, or no request left this machine) a key
    // this run wrote goes, so a corrected BRICOLE_URL starts clean. Any other failure may follow
    // a create that committed, so the key stays and the same command finds that artifact.
    if (!mayHaveRun(error)) {
      if (link === undefined) await removeLink();
      throw error;
    }
    throw resumable(
      asCliError(error),
      "The create may have reached the host. The attempt is saved, so the same command finds the same artifact.",
      publishLine(source, "--title", pasted(name)),
    );
  }
}

export async function rollback(
  values: Values,
  revisionTyped: string | undefined,
  json: boolean,
  invocation: Invocation,
): Promise<string> {
  const { log, again } = invocation;
  const to = parseRevision(revisionTyped ?? "", `${program} rollback --help`);
  const given = artifactFlag(values);
  const base = hostFromEnvironment();
  const api = host(base, await credentialFromEnvironment(base, again), log, again);
  const artifact = await target(given, base);
  // A rollback sends revision k's manifest back unchanged, against the head read now.
  const earlier = await api.readRevision(artifact, to).catch(async (error: unknown) => {
    if (!(error instanceof Refused) || error.body.error !== "not-found") throw error;
    // The artifact may be what is missing: then its read refuses too, and says so.
    const newest = await api.read(artifact);
    const page = new URL("revisions", newest.url.endsWith("/") ? newest.url : `${newest.url}/`)
      .href;
    const only = newest.revision === 1;
    throw new CliError(
      `There is no revision ${to} of ${artifact}: ${only ? "it has only revision 1, so there is nothing to roll back to" : `the newest is revision ${newest.revision}`}. Its revisions are at ${page}.`,
      {
        code: "not-found",
        try: only
          ? null
          : `${program} rollback ${newest.revision - 1}${given === undefined ? "" : ` --artifact ${artifact}`}`,
        exit: 1,
        artifact,
        fields: { status: error.status, url: page, currentRevision: newest.revision },
      },
    );
  });
  const head = await api.read(artifact);
  // A rollback from the linked folder that replaced only this folder's own revision is the
  // author's choice, so the link records it and the next publish replaces it without asking. One
  // over someone else's revision leaves the link alone: the next publish still stops.
  const link = given === undefined ? await readLink() : undefined;
  const own =
    link !== undefined &&
    "artifact" in link &&
    link.artifact === artifact &&
    // A link with no revision cannot show that the head was this folder's, so it stays as it is.
    link.revision === head.revision;
  try {
    const outcome = await publishLoop(
      api,
      artifact,
      head.revision,
      { manifest: earlier.manifest },
      undefined,
    );
    if (own)
      await writeLink({ host: base.origin, artifact, revision: outcome.answer.revision }).catch(
        (error: unknown) =>
          console.error(
            `Could not record revision ${outcome.answer.revision} in ${linkPath}: ${reason(error)}. The next publish from this folder will stop and ask for --replace ${outcome.answer.revision}.`,
          ),
      );
    return describe({ ...outcome, linked: false, rolledBackTo: to }, json, log);
  } catch (error) {
    throw await stale(error, artifact, head.revision, api, {
      verb: "roll back",
      command: () => again,
      origin: base,
    });
  }
}

const reason = (error: unknown) =>
  (error as { code?: unknown } | undefined)?.code === "EACCES"
    ? "permission denied"
    : "the file system refused";
