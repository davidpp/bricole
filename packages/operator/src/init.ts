// `init`: writes a commented operator file from the example for one sign-in provider.
// It never overwrites a file and touches no account. On a terminal it asks for the provider
// when --sign-in names none; elsewhere it takes email, and says so.
import { open, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { signIns, type SignIn } from "./args";
import { configFlag, failure, packageDir, program, pasted, shown, usageError } from "./program";

const examples: Readonly<Record<SignIn, string>> = {
  email: "bricole.example.jsonc",
  oidc: "bricole.oidc.example.jsonc",
  access: "bricole.access.example.jsonc",
};

const describe: Readonly<Record<SignIn, string>> = {
  email: "A code mailed to each person, through Cloudflare Email Sending",
  oidc: "Your own OpenID Connect provider",
  access: "Cloudflare Access in front of the host",
};

const toFill: Readonly<Record<SignIn, string>> = {
  email: "account, domains and sender",
  oidc: "account, domains, issuer and client ID",
  access: "account, domains, team domain and audience",
};

/** The example for `signIn`, its header's commands as the reader runs them on `file`. */
export async function starter(
  signIn: SignIn,
  file = join(process.cwd(), "bricole.jsonc"),
): Promise<string> {
  const text = await Bun.file(join(packageDir, examples[signIn])).text();
  return (
    text
      // The header's commands, as init printed them: the program the reader runs, and the file.
      .replace(
        /^\/\/   bricole-operator (.*)$/gm,
        (_, command: string) =>
          `//   ${program} ${command}${command === "login" ? "" : configFlag(file)}`,
      )
      .replace(
        /^  "\$schema":.*$/m,
        "  // For editor validation, point $schema at the installed @bricole/operator/schema/config-1.json.",
      )
  );
}

async function ask(): Promise<SignIn> {
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    process.stderr.write("How do people sign in to this host?\n");
    for (const name of signIns) process.stderr.write(`  ${name.padEnd(7)} ${describe[name]}\n`);
    for (;;) {
      const answer = (await prompt.question("Sign-in [email]: ")).trim().toLowerCase();
      if (answer === "") return "email";
      if ((signIns as readonly string[]).includes(answer)) return answer as SignIn;
      process.stderr.write("Type email, oidc or access, or press Enter for email.\n");
    }
  } catch {
    // The terminal closed the input (Ctrl-D) before an answer.
    throw usageError(
      "No sign-in was chosen, so nothing was written.",
      `${program} init --sign-in email`,
    );
  } finally {
    prompt.close();
  }
}

export async function init(file: string, chosen: SignIn | undefined): Promise<number> {
  const existing = await stat(file).catch(() => undefined);
  if (existing?.isDirectory())
    throw usageError(
      `${shown(file)} is a folder; name a file inside it.`,
      `${program} init ${pasted(shown(join(file, "bricole.jsonc")))}`,
    );
  if (existing !== undefined)
    throw failure(
      `${shown(file)} already exists, and init never overwrites a file.`,
      `${program} check${configFlag(file)}`,
    );
  const folder = await stat(dirname(file)).catch(() => undefined);
  if (folder === undefined || !folder.isDirectory())
    throw usageError(
      `The folder ${shown(dirname(file))} does not exist.`,
      `mkdir -p ${pasted(shown(dirname(file)))} && ${program} init ${pasted(shown(file))}`,
    );

  const signIn = chosen ?? (process.stdin.isTTY && process.stdout.isTTY ? await ask() : "email");
  const text = await starter(signIn, file);
  // "wx" refuses a file created since the check above rather than replacing it.
  const writeFailure = () =>
    failure(
      `Could not write ${shown(file)}. Choose a writable location for the starter file.`,
      `${program} init "$(mktemp -d)/bricole.jsonc" --sign-in ${signIn}`,
    );
  const handle = await open(file, "wx").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST")
      throw failure(
        `${shown(file)} already exists, and init never overwrites a file.`,
        `${program} check${configFlag(file)}`,
      );
    throw writeFailure();
  });
  try {
    await handle.writeFile(text).catch(() => {
      throw writeFailure();
    });
  } finally {
    await handle.close();
  }
  const provider = { email: "email", oidc: "OIDC", access: "Cloudflare Access" }[signIn];
  console.log(
    `Wrote ${shown(file)} for ${provider} sign-in. Replace its fictional ${toFill[signIn]}, then run these in order, doing the setup check prints once you have signed in:`,
  );
  console.log(`  ${program} check${configFlag(file)}`);
  console.log(`  ${program} login`);
  console.log(`  ${program} plan --new${configFlag(file)}`);
  console.log(`  ${program} deploy --new --save${configFlag(file)}`);
  return 0;
}
