// The scan of the .env files Bun loads for a variable that changes how bricole's requests are sent.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refuseRequestSettingsInEnvFile, requestSettings } from "./environment";
import { CliError } from "./errors";

let folder = "";
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "bricole-env-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

/** The refusal for `files` written afresh in the folder under NODE_ENV `nodeEnv`, or null. */
async function refusal(files: Record<string, string>, nodeEnv?: string) {
  await rm(folder, { recursive: true, force: true });
  folder = await mkdtemp(join(tmpdir(), "bricole-env-"));
  for (const [name, text] of Object.entries(files)) await Bun.write(join(folder, name), text);
  try {
    await refuseRequestSettingsInEnvFile(folder, nodeEnv);
    return null;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { message: error.message, ...error.failure };
  }
}

const sentence = (file: string, names: string, many = false) =>
  many
    ? `${file} in this folder sets ${names}, which change where or how bricole sends its requests, and bricole stops while a project file sets them: remove them from ${file}, and export them in your shell instead if bricole should use them.`
    : `${file} in this folder sets ${names}, which changes where or how bricole sends its requests, and bricole stops while a project file sets it: remove it from ${file}, and export it in your shell instead if bricole should use it.`;

test("each variable that changes where or how a request goes stops the command, with no Try line", async () => {
  for (const name of requestSettings)
    expect(await refusal({ ".env": `${name}=0\n` })).toEqual({
      message: sentence(".env", name),
      code: "request-setting-in-env-file",
      try: null,
      exit: 2,
    });
});

test("an assignment is read as Bun reads it, and an empty value changes nothing", async () => {
  for (const line of [
    "HTTPS_PROXY=http://proxy.example",
    "  export HTTPS_PROXY = http://proxy.example",
    "HTTPS_PROXY: http://proxy.example",
    "HTTPS_PROXY :\thttp://proxy.example",
    'HTTPS_PROXY="http://proxy.example" # the office proxy',
    "HTTPS_PROXY=p#comment",
  ])
    expect({ line, code: (await refusal({ ".env": `APP=1\n${line}\n` }))?.code }).toEqual({
      line,
      code: "request-setting-in-env-file",
    });
  for (const line of [
    "HTTPS_PROXY=",
    'HTTPS_PROXY=""',
    "HTTPS_PROXY=''",
    "HTTPS_PROXY= # none",
    "HTTPS_PROXY=#none",
    // Bun reads a colon as the delimiter only before a space or tab.
    "HTTPS_PROXY:http://proxy.example",
    "# HTTPS_PROXY=http://proxy.example",
    "MY_HTTPS_PROXY=http://proxy.example",
    "HTTPS_PROXY_URL=http://proxy.example",
    "Https_Proxy=http://proxy.example",
    "APP_NOTE=set HTTPS_PROXY=x",
  ])
    expect({ line, refused: await refusal({ ".env": `${line}\n` }) }).toEqual({
      line,
      refused: null,
    });
});

test("the certificate check counts only when it is turned off, with 0", async () => {
  for (const value of ["0", '"0"', "0 # local https"])
    expect((await refusal({ ".env": `NODE_TLS_REJECT_UNAUTHORIZED=${value}\n` }))?.code).toBe(
      "request-setting-in-env-file",
    );
  for (const value of ["1", "", "false", "00"])
    expect(await refusal({ ".env": `NODE_TLS_REJECT_UNAUTHORIZED=${value}\n` })).toBeNull();
});

test("the settings Bun reads only when exported, and BRICOLE_URL, are left alone", async () => {
  expect(
    await refusal({
      ".env": [
        "BRICOLE_URL=https://bricole.example.invalid",
        "NODE_EXTRA_CA_CERTS=/certs/extra.pem",
        "SSL_CERT_FILE=/certs/bundle.pem",
        "SSL_CERT_DIR=/certs",
        "BUN_CONFIG_VERBOSE_FETCH=curl",
      ].join("\n"),
    }),
  ).toBeNull();
});

test("only the files Bun loads for this run's NODE_ENV are read", async () => {
  const proxy = "HTTPS_PROXY=http://proxy.example\n";
  const loads: Record<string, readonly string[]> = {
    "(unset)": [".env", ".env.local", ".env.development", ".env.development.local"],
    "": [".env", ".env.local", ".env.development", ".env.development.local"],
    staging: [".env", ".env.local", ".env.development", ".env.development.local"],
    production: [".env", ".env.local", ".env.production", ".env.production.local"],
    test: [".env", ".env.test", ".env.test.local"],
  };
  const named = [
    ".env",
    ".env.local",
    ".env.development",
    ".env.development.local",
    ".env.production",
    ".env.production.local",
    ".env.test",
    ".env.test.local",
    ".env.staging",
    ".env.example",
    ".env.bak",
  ];
  for (const [nodeEnv, loaded] of Object.entries(loads))
    for (const file of named)
      expect({
        nodeEnv,
        file,
        refused: (await refusal({ [file]: proxy }, nodeEnv === "(unset)" ? undefined : nodeEnv))
          ?.message,
      }).toEqual({
        nodeEnv,
        file,
        refused: loaded.includes(file) ? sentence(file, "HTTPS_PROXY") : undefined,
      });
});

test("NODE_ENV a development file sets may not be exported, so both modes' files are read", async () => {
  const proxy = "HTTPS_PROXY=http://proxy.example\n";
  // Bun loaded the development files, whatever NODE_ENV now reads.
  expect(
    (await refusal({ ".env": "NODE_ENV=production\n", ".env.development": proxy }, "production"))
      ?.code,
  ).toBe("request-setting-in-env-file");
  expect(
    (await refusal({ ".env": "NODE_ENV=production\n", ".env.production": proxy }, "production"))
      ?.code,
  ).toBe("request-setting-in-env-file");
  // A file that sets another value means NODE_ENV was exported: the mode is known.
  expect(
    await refusal({ ".env": "NODE_ENV=staging\n", ".env.development": proxy }, "production"),
  ).toBeNull();
});

test("the first loaded file that sets any is named, with every one it sets", async () => {
  expect(
    (
      await refusal({
        ".env.local": "no_proxy=localhost\nNODE_TLS_REJECT_UNAUTHORIZED=0\nHTTPS_PROXY=http://p\n",
        ".env.development": "HTTP_PROXY=http://p\n",
        ".envrc": "export HTTP_PROXY=http://p\n",
      })
    )?.message,
  ).toBe(sentence(".env.local", "HTTPS_PROXY, no_proxy and NODE_TLS_REJECT_UNAUTHORIZED", true));
});
