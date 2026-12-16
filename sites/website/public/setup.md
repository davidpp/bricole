# Set up Bricole with an agent

Use [Bun](https://bun.sh) 1.4.4 or later and the published npm packages. Ask only for missing details. Keep secrets, one-time codes and private callbacks out of chat, command arguments and logs.

## Find or install the host

**Existing host.** Confirm the HTTPS origin. Leave its sign-in method and Cloudflare resources alone. Go straight to [Verify access](#verify-access).

**New host.** Confirm the Cloudflare account, Workers Paid plan and domain in that account. Ask **“How should people sign in?”** before creating the configuration. Cloudflare account permission lets the operator deploy. Cloudflare Access is just one [sign-in option](https://docs.bricole.app/docs/authentication/).

- Email codes (default) need a verified Email Sending domain. Use `bunx bricole-operator init --sign-in email`.
- An existing OpenID Connect provider needs an OIDC client. Use `bunx bricole-operator init --sign-in oidc`.
- Cloudflare Access needs a Zero Trust application and policy. Use `bunx bricole-operator init --sign-in access`.

Follow [Install a Bricole host](https://docs.bricole.app/docs/installation.md) in a separate private folder. Pin `@bricole/operator` and use the chosen command in place of plain `init`. Check the configuration, authenticate to Cloudflare, then review DNS and identity changes with the person before applying them. Show the proposed deployment from `bunx bricole-operator plan --new` and wait for approval. Keep deployment in a private terminal. Have the person save the secrets and claim the first admin account at `/setup` before continuing.

## Verify access

Use the person's existing connection to the confirmed host. Check access **before creating a project**.

- **MCP.** Call `list_artifacts` with `{"relation":"owned"}`. Use the same connection to publish. Skip CLI sign-in.
- **Shell.** Replace the example origin and run the following outside the installation folder. For unattended use, load `BRICOLE_TOKEN` from a secret manager first. It takes precedence over a saved sign-in.

```sh
export BRICOLE_URL=https://bricole.example.com
bunx --package @bricole/cli bricole call list_artifacts --relation owned
```

An empty list confirms sign-in. If the CLI needs a personal sign-in, run `bunx --package @bricole/cli bricole login`, keep it running during [browser approval or remote sign-in](https://docs.bricole.app/docs/connect-your-agent/#sign-in-from-the-command-line), then repeat the check. Confirm creator or admin access and write permission before publishing. A successful list alone proves only read access.

## Leave one useful artifact

- **Quickstart requested, or a new host without another request.** Look for **Getting started with Bricole** in the project and the owned artifacts. Reuse it if present. If missing, [create one private quickstart](https://docs.bricole.app/docs/collaborative-document.md#create-a-private-quickstart), replace the sample with the starter text and read it back. This works on existing hosts too.
- **Another request.** Make only that artifact. Use [Docs](https://docs.bricole.app/docs/collaborative-document.md) for briefs and shared writing or a [mockup](https://docs.bricole.app/docs/first-artifact.md) for an HTML page. For other templates, follow the [catalog setup instructions](https://github.com/davidpp/bricole/tree/main/templates). Reuse the verified connection.

On retry, resume the same project and artifact. Keep the folder link or the MCP artifact ID. Send the person the verified artifact URL. Leave sharing off unless requested.
