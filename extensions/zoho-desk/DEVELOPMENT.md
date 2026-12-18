# Zoho Desk Extension Developer Guide

Use this guide to build, test and maintain the extension. See the [README](README.md) for setup, node fields and upgrade guidance.

## Package Boundary

This is the first proposed community release of the Zoho Desk extension. Work in `extensions/zoho-desk` or the standalone directory containing `package.json`.

The extension supports [Knowledge synchronization](https://docs.cognigy.com/ai/agents/develop/knowledge-ai/knowledge-connectors#restrictions) and requires Cognigy.AI 2026.5 or later.

## Runtime Shape

`src/module.ts` registers 28 typed workflow nodes and six child branches under `src/nodes/`, with one file per descriptor. Flows can create and look up tickets, add private comments and send replies or attachments. A separate Knowledge Connector under `src/knowledge-connectors/` imports published Zoho Desk help-center articles into Cognigy Knowledge. Both use the `zoho-desk-oauth` connection schema from `src/connections/`.

For regular REST calls, `executeZohoRequest` in `src/helpers/request.ts` validates the storage destination before building the request. It stores either the result or a sanitized error in the selected Input or Context field.

The Knowledge Connector shares the `zohoDeskRequest` client. If a read or upsert fails, stop the import and skip cleanup.

## New Developer Setup

Use Node.js 22.14 or newer in the 22 LTS line and a shell with `tar`. Run these commands in the extension directory.

```bash
npm ci
npm run build
```

`npm run build` runs three stages. Keep npm lifecycle hooks enabled. Using `--ignore-scripts` skips `prelint` and `prezip`.

1. `transpile` compiles the extension into `build/`.
2. `prelint` runs ESLint and checks the full TypeScript project with TSLint. `lint` then runs the repository's standard TSLint command.
3. `prezip` runs `npm run structure`, `npm run smoke` and `npm test` in order. `zip` creates the upload archive.

All three checks in `prezip` import compiled modules. Run `npm run transpile` first when running them separately. Use a clean build directory after moving or renaming source files so the archive excludes obsolete modules.

## Credentials For Manual Testing

Never commit real Zoho credentials or refresh tokens. Use placeholders in docs, examples, and issue notes.

Use these placeholders for the Cognigy connection.

```text
clientId=<zoho-self-client-id>
clientSecret=<zoho-self-client-secret>
refreshToken=<zoho-refresh-token>
dataCenter=eu
orgId=auto
allowedDownloadOrigins=-
```

Select the account's [data center](README.md#connection) and set `orgId` explicitly if discovery is ambiguous. A blank `allowedDownloadOrigins` or `-` disables attachment downloads by URL.

For manual setup, follow [Self Client Setup](README.md#self-client-setup). Supply `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_SELF_CLIENT_CODE`, and the account's `ZOHO_DATA_CENTER` through the environment. The helper also accepts `--clientId` and `--dataCenter` overrides. It rejects secret and grant-code arguments.

Provide `--output-file` with an unused absolute path in a private local directory outside the checkout. The helper creates the file exclusively with mode `0600` on POSIX. On Windows it restricts access to the current account using `whoami.exe` and `icacls.exe` before contacting Zoho. Permission errors stop the exchange. Responses and caught errors stay out of the console. After transferring the refresh token privately, remove the plaintext file and clear the credential variables.

## Build And Package Workflow

Build and inspect the Cognigy upload archive.

```bash
npm run build
tar tzf zoho-desk.tar.gz
```

The archive should contain only the compiled `build/` tree, `package.json`, `package-lock.json`, `README.md` and `icon.png`.

Create a source archive for sharing or review in a POSIX shell with `zip` and `unzip` installed. This optional step is separate from the Cognigy upload build.

```bash
npm run zip:source
unzip -tq zoho-desk-source-v$(node -p "require('./package.json').version").zip
```

Include the source, scripts, configuration, icon and both guides in the source ZIP. Exclude dependencies, compiled files and previous archives.

## Adding Or Changing Nodes

1. Export one descriptor per `src/nodes/<area>/<type>.ts` file using `createNodeDescriptor`. Each workflow node needs a local interface such as `IGetTicketParams` extending `INodeFunctionBaseParams`. Match its typed config keys to the registered fields.
2. Type the connection as `IZohoDeskConnection`. Keep shared payload, validation and storage logic under `src/helpers/`. Use the `zohoDesk` namespace for default storage keys.
3. For branches, follow `getTicket` and `filterTickets`. The parent owns the request and declares `dependencies.children`. Each child sets `parentType` and omits the handler.
4. Register every descriptor in `src/module.ts`. Document fields, results and required scopes in `README.md`. The smoke check verifies the node reference against the registered fields.
5. Update `scripts/structure.cjs` and `scripts/smoke.js` as needed, add regression tests and run `npm run build`.

## Adding Or Changing Knowledge Connectors

1. Define the connector with `createKnowledgeConnector` under `src/knowledge-connectors/`. Register it in `src/module.ts` and reuse `zohoDeskRequest`.
2. Keep the Knowledge Source `externalIdentifier` stable within its scope. Sanitize descriptions and check chunk and metadata limits before each upsert. Use `Intl.Segmenter` to preserve Unicode characters when splitting long words.
3. Before deleting stale sources, confirm the scope and article listing again. Earlier upserts may remain after a failed sync.
4. Cover category selection, pagination, chunking, unchanged sources and cleanup with offline tests. Run `npm run build` and update `README.md`.

## API Client Rules

The shared client in `src/helpers/zohoDeskClient.ts` uses fixed API and Accounts origins for each region.

- Reuse the bounded worker-local grant cache. Coalesce in-flight refreshes and keep organization discovery scoped to the grant. Keep credentials, authorization headers and raw provider messages out of all results and logs.
- Retry a read at most once after specific token errors. Do not retry writes. Keep one organization and one execution deadline across all pages of a Flow node.
- Resolve `orgId` automatically through `/organizations` unless an explicit value is available.
- Send `orgId` as a Zoho Desk request header.
- Serialize only a controlled message, status, recognized error code and retry delay. Preserve the unconfirmed flag after an ambiguous write. Never classify an SDK storage failure as a failed external write.
- Keep legacy `requestTimeoutMs` values within 1–15 seconds. Shared OAuth refresh and organization discovery each have an 8-second transport limit. Each caller waits according to its own timeout and remaining deadline.
- Do not write attachment payloads to the local filesystem.
- Keep article Knowledge import read-only and covered by `Desk.articles.READ`.

When adding endpoints, keep destructive or broad administrative APIs out unless the product scope explicitly changes.

Current intentionally excluded operations include:

- delete contact
- delete attachment
- delete resolution
- spam
- merge
- trash
- broad admin/configuration APIs

The article Knowledge Connector imports published help-center article bodies only. Do not add ticket, ticket comment, attachment, or translated-variant import to that connector without a deliberate versioned scope change.

## Manual Acceptance Testing

Local build checks do not call Zoho. Manual acceptance requires real credentials and a Cognigy environment.

Run write and import scenarios only in an isolated sandbox with test data, after confirming the appropriate permissions. For read-only validation, follow the lookup example in the README.

### Sandbox checks

- Create a Cognigy connection using credentials for a dedicated Zoho Desk test account.
- List departments, agents and mail reply addresses.
- Create, get, update and filter tickets.
- Verify the Found, Not Found and Error branches.
- Send a ticket reply.
- Add public and private ticket comments.
- List threads and conversations.
- Upload one attachment from a URL and another from Base64 data.
- Add, remove and replace tags.
- Create, list, get and update contacts.
- List tickets by contact.
- Get and update a ticket resolution.
- Configure `Zoho Desk Articles` with a root category name and category path.
- Check that ambiguous names prompt the user to enter an ID. Verify that an explicit ID takes precedence over the corresponding name or path.
- Run a small article import and confirm the sources, chunks, metadata and scope of cleanup.
- Enter invalid OAuth credentials and verify that the node stores a structured error.

## Troubleshooting

### Build Cannot Find Module After Moving Folders

From the root of Cognigy/Extensions, enter the package directory before running npm.

```bash
cd extensions/zoho-desk
npm ci
npm run build
```

The package scripts expect `src`, `scripts`, `tsconfig.json`, and `package.json` to be in the current working directory.

### Cognigy Upload Fails Or Extension Does Not Load

Rebuild and inspect the tarball:

```bash
npm run build
tar tzf zoho-desk.tar.gz
```

The tarball must include `build/module.js`, package files, README, and `icon.png`. If `build/module.js` is missing, the TypeScript step did not produce the compiled extension.

### Node Is Missing In Cognigy

Check:

- the node is exported from its source file
- `src/module.ts` imports and registers it
- `scripts/smoke.js` includes the node type
- `npm run build` was run before packaging

Then inspect `build/module.js` or run the smoke test directly:

```bash
npm run transpile
node scripts/smoke.js
```

### Knowledge Connector Is Missing In Cognigy

Check:

- `src/module.ts` imports and registers `zohoDeskKnowledgeConnector` in the `knowledge` array
- `scripts/smoke.js` expects exactly `zohoDeskKnowledgeConnector` in `extension.knowledge`
- `npm run build` was run before packaging

Then inspect `build/module.js` or run:

```bash
npm run transpile
node scripts/smoke.js
```

### Knowledge Connector Imports No Articles

- Confirm that the Self Client refresh token includes `Desk.articles.READ`.
- When selecting by name, clear **Root Category ID** and **Category ID**. Check that the root name and each path segment match Zoho Desk display names, ignoring case.
- For duplicate names, enter the appropriate ID. **Root Category ID** takes precedence over **Root Category Name**. **Category ID** takes precedence over **Category Path**.
- Verify that the selected articles are published and match the **Permission** filter. The default is public.
- Check that **Maximum Articles** covers the expected number of articles in the selected scope.

### OAuth Refresh Fails

Check:

- `dataCenter` matches the Zoho account region
- the Self Client ID and secret are from the same Zoho account
- the grant code was exchanged only once
- the refresh token is copied exactly
- required Desk scopes were included when generating the grant code

The token endpoint is derived from the selected data center.

### Organization Resolution Fails

Choose an explicit organization ID when the Self Client has access to multiple organizations. Automatic selection requires a single result from GET /organizations.

### Request Returns A Structured Error

Structured errors are expected for Zoho API failures. Inspect the stored result object:

```json
{
  "error": {
    "message": "...",
    "status": 401,
    "errorCode": "INVALID_OAUTH"
  }
}
```

Use `status`, `errorCode` and the sanitized message to decide whether the issue is credentials, scopes, request payload shape, or a Zoho-side validation error.
