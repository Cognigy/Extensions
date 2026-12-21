# Zoho Desk Extension

Cognigy flows can create and look up Zoho Desk tickets, add private comments for support agents, and send replies or attachments. A separate Knowledge Connector imports published Zoho Desk help-center articles into Cognigy Knowledge.

The extension uses the Zoho Desk REST API `/api/v1` with Zoho's Self Client OAuth authorization-code flow. Cognigy stores a long-lived refresh token and uses it to refresh one-hour access tokens automatically.

## Quick start

1. [Build the extension](#build) in its own directory. Upload `zoho-desk.tar.gz` under **Extensions** in an isolated Cognigy project.
2. Set up a [Zoho Self Client](#self-client-setup) for a test portal. Start with `Desk.departments.READ` for List Departments and `Desk.basic.READ` for automatic organization discovery.
3. Configure the [connection](#connection) with the matching data center. Select it in **List Departments**, set the limit to `1` and inspect `input.zohoDesk.departments`.
4. Choose an [example flow](#example-flows-and-verification) or configure the [Knowledge Connector](#knowledge-connector). Grant the [scopes](#oauth-scopes) needed by that operation.

See the [node reference](#nodes-and-endpoints), [result storage and errors](#result-storage) and [version log](#version-log).

## Requirements

- **Cognigy.AI 2026.5 or later.** This extension supports [Knowledge synchronization](https://docs.cognigy.com/ai/agents/develop/knowledge-ai/knowledge-connectors#restrictions). Check your platform version before installing.
- Cognigy.AI extension upload permissions.
- A Zoho Desk Self Client in the Zoho API Console.
- A Self Client grant code exchanged for a refresh token.
- Zoho Desk OAuth scopes listed below.

## OAuth Scopes

Select only the permissions needed by the flow. Use a separate read-only grant for lookup tests. Organization discovery needs basic read access. Ticket lookups use ticket read access and filtering uses search access. Add department read access for List Departments. Article import requires article read access. The full set used across the extension is below.

- `Desk.tickets.READ`
- `Desk.tickets.CREATE`
- `Desk.tickets.UPDATE`
- `Desk.search.READ`
- `Desk.basic.READ`
- `Desk.departments.READ`
- `Desk.agents.READ`
- `Desk.channels.email.READ`
- `Desk.contacts.READ`
- `Desk.contacts.CREATE`
- `Desk.contacts.UPDATE`
- `Desk.articles.READ`

Add write scopes only to flows that change records. The knowledge import never needs permission to write to Zoho.

## Self Client Setup

Use Zoho's Self Client option for backend/app-to-app Desk access:

1. Go to the Zoho API Console.
2. Create a `Self Client`.
3. Copy the `Client ID` and `Client Secret`.
4. Open the Self Client `Generate Code` tab.
5. Enter the required Desk scopes as comma-separated values.
6. Select a grant-code expiry, enter a description, and generate the code.
7. If Zoho asks for a Desk portal, select the portal this extension should access.
8. Exchange the generated code for an access token and refresh token.
9. Store the refresh token in the Cognigy connection.

The grant code is short-lived and one-time use. The refresh token is the value Cognigy needs for ongoing server-to-server calls.

Run the helper from the Zoho Desk package directory. Supply the following environment variables from a secure local credential manager. Keep secrets and grant codes out of shell history and process arguments.

- `ZOHO_CLIENT_ID` and `ZOHO_CLIENT_SECRET` identify your Self Client.
- `ZOHO_SELF_CLIENT_CODE` holds the one-time grant code.
- Set `ZOHO_DATA_CENTER` to the account region. It defaults to `com`.

Choose a new file in a private local directory outside the checkout and any synced or shared folders. On Linux and macOS, restrict the directory to your user before running the helper.

```bash
mkdir -m 700 "$HOME/.zoho-private"
node scripts/zoho-exchange-self-client-code.js --output-file "$HOME/.zoho-private/desk-refresh.txt"
```

In PowerShell, use a private directory on a local NTFS volume.

```powershell
$privateDir = Join-Path $env:LOCALAPPDATA "ZohoPrivate"
New-Item -ItemType Directory -Path $privateDir -Force | Out-Null
node scripts/zoho-exchange-self-client-code.js --output-file (Join-Path $privateDir "desk-refresh.txt")
```

The helper reserves the new file before exchanging the code and never overwrites an existing file. It writes only the refresh token as plain text with user-only permissions. Transfer it privately to the Cognigy connection, remove the temporary file, and clear the credential variables. If the exchange fails after Zoho receives the request, generate a fresh grant code.

Supported data centers:

| Data Center | Accounts URL | Desk API URL |
| --- | --- | --- |
| `com` | `https://accounts.zoho.com` | `https://desk.zoho.com/api/v1` |
| `eu` | `https://accounts.zoho.eu` | `https://desk.zoho.eu/api/v1` |
| `in` | `https://accounts.zoho.in` | `https://desk.zoho.in/api/v1` |
| `com.au` | `https://accounts.zoho.com.au` | `https://desk.zoho.com.au/api/v1` |
| `jp` | `https://accounts.zoho.jp` | `https://desk.zoho.jp/api/v1` |
| `ca` | `https://accounts.zohocloud.ca` | `https://desk.zohocloud.ca/api/v1` |
| `sa` | `https://accounts.zoho.sa` | `https://desk.zoho.sa/api/v1` |
| `uk` | `https://accounts.zoho.uk` | `https://desk.zoho.uk/api/v1` |

If `dataCenter` is empty, the extension uses `com`.

## Connection

Create a Cognigy connection of type `Zoho Desk Self Client OAuth`.

| Field | Description |
| --- | --- |
| `clientId` | Self Client ID from the Zoho API Console. |
| `clientSecret` | Self Client secret from the Zoho API Console. |
| `refreshToken` | Refresh token returned after exchanging the Self Client grant code. |
| `dataCenter` | Zoho data center code such as `com`, `eu`, `in`, `com.au`, `jp`, `ca`, `sa`, or `uk`. Defaults to `com` when empty. |
| `orgId` | Optional. Enter the exact Desk organization ID. Use `auto` or leave empty when the grant has access to a single organization. |
| `allowedDownloadOrigins` | Optional comma-separated HTTPS origins, e.g. `https://files.example.org`. An empty value or `-` disables URL downloads. |

Automatic discovery calls `GET /organizations` and requires exactly one organization. The client sends the selected ID as the `orgId` header. Each warm worker reuses a grant until shortly before expiry. Concurrent calls share refreshes. Separate workers have separate caches. The client limits refresh starts per credential set on one worker to [ten in ten minutes](https://www.zoho.com/developer/oauth/token-limits.html).

## Knowledge Connector

`Zoho Desk Articles` imports published Zoho Desk help-center articles into Cognigy Knowledge. It uses the same `zoho-desk-oauth` connection as the workflow nodes and requires `Desk.articles.READ` on the refresh token.

The connector imports article text only. It does not import tickets, ticket comments, attachments, or separate translated article variants.

### Article Filters

| Field | Description |
| --- | --- |
| `Knowledge Source Prefix` | Prefix used for Knowledge Source names. Defaults to `Zoho Desk`. |
| `Root Category Name` | Optional root Knowledge Base category name, for example `Support`. Matching is case-insensitive and exact. |
| `Category Path` | Enter a path relative to the root category. If both Category Path and Category ID are blank, the connector selects the root category. |
| `Root Category ID` | If provided, this ID takes precedence over Root Category Name. Clear it to select the root by name. |
| `Category ID` | If provided, this ID takes precedence over Category Path. Clear it to select a category by path. |
| `Include Child Categories` | When enabled, imports the selected category and all descendants. Defaults to enabled. |
| `Permission` | `ALL` selects public articles and is the default even when blank. Explicitly choose `REGISTEREDUSERS` or `AGENTS` only in a dedicated store protected for that audience. |
| `Maximum Articles` | Safety limit for one run. Choose `1` to `500`. The default is `50`. |
| `Maximum Chunk Characters` | Plain-text chunk size from `500` to `2000`. Defaults to `2000`. |
| `Tags` | Up to 50 distinct tags including the two built-in tags, `zoho-desk` and `articles`. |

The connector trims [source tags](https://docs.cognigy.com/ai/agents/develop/knowledge-ai/knowledge-source/knowledge-source-tags), converts them to lowercase and replaces runs of whitespace with a hyphen. For example, `Service Desk` becomes `service-desk`. Empty tags and duplicates are ignored. Use letters `a-z`, digits, hyphens and underscores. Invalid entries or more than 50 distinct tags stop the run before Zoho is contacted. Use the normalized spelling when filtering searches.

The display name uses up to 180 characters including a short hash, leaving room for suffixes added during scheduled syncs. Descriptions use up to 200 characters. Shortening a display name preserves the full article text and the external identifier. Keep the configured prefix stable across imports.

To import articles from all categories, leave the root name, category path and both IDs blank. The permission filter and article limit still apply. To select a branch, enter a root category and a relative path such as `Getting Started / Agents`. Use IDs to resolve duplicate names. If you select a category by ID and include its descendants, also specify the root. The value `all` is reserved for source identifiers.

The connector checks the [Cognigy Knowledge Chunk limits](https://docs.cognigy.com/ai/agents/develop/knowledge-ai/knowledge-chunk/knowledge-chunk#limitations) before updating each source. An article can produce up to 1000 chunks. Each chunk can have up to 20 metadata fields including its index, with up to 1000 characters per value. Shorten oversized articles or use a larger chunk size within the supported range. Correct excessive metadata at the source.

If existing sources appear to be missing, the connector checks the selected scope and article listing again before deleting stale sources. This adds read requests only when cleanup is needed. A conflicting, incomplete or failed check prevents cleanup. Retry the sync when the source has stabilized.

Run one sync at a time for each store. If a chunk fails, the connector tries to remove only the new or temporary source for that article and stops the sync. Once that source is removed, an unchanged retry can rebuild the article. If removal fails, inspect the affected source in the store and remove any incomplete copy before retrying. Keep the last complete version.

**Access control**. A permission filter selects content. It cannot grant or enforce end-user access in Cognigy. Check category restrictions in Zoho, including groups and IP rules. Use a separate, access-controlled store and authenticated retrieval flow per restricted audience. Keep restricted categories out of a public store. Rejecting a conflicting audience among visible sources is an additional check. The connector cannot inspect the whole store's authorization policy.

Each imported detail must confirm the article ID, published status, permission, content and applicable category. The connector fingerprints the text, chunks, tags and metadata to let Cognigy skip unchanged content. Cleanup considers only current-format identifiers matching region, organization, source prefix, category selection and audience. A truncated, ambiguous or failed crawl skips cleanup. A failed operation may leave earlier writes in place. If access changes, suspend retrieval until stale sources have been reviewed.

## Nodes and Endpoints

All nodes require a connection. Parameter names marked **bold** are required by the editor. The result column gives the default path under Input or Context. Nodes return the Zoho response, subject to the size and error rules below. An ID refers to the Zoho record ID, which can differ from a visible ticket number. Where available, **Unspecified** leaves an optional yes/no field blank.

### Ticket Workflow

| Node | Endpoint | Parameters | Default result |
| --- | --- | --- | --- |
| `createTicket` | `POST /tickets` | **`subject`**, **`departmentId`**, `description`, `email`, `contactLastName`, `contactId`, `status`, `priority`, `channel`, `additionalTicketFields` | `zohoDesk.ticket` |
| `getTicket` | `GET /tickets/{ticketId}` | **`ticketId`**, `include` | `zohoDesk.ticket` |
| `updateTicket` | `PATCH /tickets/{ticketId}` | **`ticketId`**, **`ticket`**, `disableClosureNotification` | `zohoDesk.updatedTicket` |
| `filterTickets` | `GET /tickets/search` | `departmentId`, `from`, `limit`, `subject`, `email`, `status`, `priority`, `ticketNumber`, `contactId`, `assigneeId`, `sortBy`, `customField1`, `rawQueryParams` | `zohoDesk.tickets` |
| `replyToTicket` | `POST /tickets/{ticketId}/sendReply` | **`ticketId`**, **`message`**, **`fromEmailAddress`**, **`to`**, `cc`, `bcc`, **`contentType`**, `sendImmediately`, `isForward`, `threadId`, `attachmentIds` | `zohoDesk.reply` |

For `createTicket`, supply either an existing contact ID or an email address. A contact ID takes precedence. The update payload must be a nonempty JSON object. Set `disableClosureNotification` explicitly when closing a ticket.

Reply to Ticket can send email. Use a sender address configured in Zoho Desk. Choose **HTML** (`html`) or **Plain text** (`plainText`) for the message. Use **Forward Email** (`isForward`) to forward a message. For notes intended only for agents, add a private comment.

For updates, replies and comments, HTTP 204 indicates success without a body. With a JSON body, an update needs the requested ticket ID or a ticket number if no ID was supplied in the response. A reply or comment needs its own record ID. A missing or conflicting receipt produces `unconfirmed: true`. Check Desk before retrying.

Get Ticket selects `onFoundTicket` for a valid record with the requested ID, `onNotFoundTicket` on a Desk 404 or No Content and `onErrorTicket` on mismatched IDs or other failures. Filter Tickets selects `onFoundTicketByFilter`, `onNotFoundTicketsByFilter` or `onErrorTicketsByFilter` for matches, an empty result or an error. A malformed response is an error. Place follow-up nodes under these branches.

### Discovery

| Node | Endpoint | Parameters | Default result |
| --- | --- | --- | --- |
| `listDepartments` | `GET /departments` | `isEnabled`, `searchStr`, `chatStatus`, `from`, `limit`, `rawQueryParams` | `zohoDesk.departments` |
| `listAgents` | `GET /agents` | `searchStr`, `status`, `departmentIds`, `profileIds`, `roleIds`, `include`, `sortOrder`, `isConfirmed`, `isLightAgent`, `from`, `limit`, `rawQueryParams` | `zohoDesk.agents` |
| `listMailReplyAddresses` | `GET /mailReplyAddress` | **`departmentId`**, `isActive`, `from`, `limit`, `rawQueryParams` | `zohoDesk.mailReplyAddresses` |

Use List Departments to locate a queue, List Agents to find assignees and List Mail Reply Addresses to find senders for a department. Raw query parameters must be a JSON object. Explicit fields override matching query keys.

### Ticket Context

| Node | Endpoint | Parameters | Default result |
| --- | --- | --- | --- |
| `listTicketThreads` | `GET /tickets/{ticketId}/threads` | **`ticketId`**, `from`, `limit`, `sortBy`, `rawQueryParams` | `zohoDesk.threads` |
| `listTicketConversations` | `GET /tickets/{ticketId}/conversations` | **`ticketId`**, `from`, `limit`, `rawQueryParams` | `zohoDesk.conversations` |
| `listTicketComments` | `GET /tickets/{ticketId}/comments` | **`ticketId`**, `commentLimit`, **`commentAuthorType`**, `pageSize`, `rawQueryParams` | `zohoDesk.comments` |
| `addTicketComment` | `POST /tickets/{ticketId}/comments` | **`ticketId`**, **`content`**, **`contentType`**, **`isPublic`**, `attachmentIds` | `zohoDesk.comment` |

List Ticket Comments returns the newest comments first. You can filter by author type. Enter `0` or leave **Comment Limit** blank for all matching comments. A positive limit applies after author filtering. The node scans up to 5,000 comments within a shared time budget. It follows `hasMore` or `hasMoreRecords` even on short pages. Conflicting continuation flags, repeated pages, a missing promised page or overflow return an error.

Add Ticket Comment accepts **Plain text** (`plainText`) or **HTML** (`html`) and optional `attachmentIds`. Set `isPublic=false` for a private comment.

### Attachments

| Node | Endpoint | Parameters | Default result |
| --- | --- | --- | --- |
| `listTicketAttachments` | `GET /tickets/{ticketId}/attachments` | **`ticketId`**, `from`, `limit`, `sortBy`, `isPublic`, `include`, `rawQueryParams` | `zohoDesk.attachments` |
| `uploadTicketAttachment` | `POST /tickets/{ticketId}/attachments` | **`ticketId`**, **`sourceType`**, `fileUrl`, `fileUrlHeadersOrigin`, `fileUrlHeaders`, `base64Content`, **`fileName`**, `mimeType`, `isPublic` | `zohoDesk.attachment` |

Choose **URL** (`url`) with `fileUrl` or **Base64** (`base64`) with `base64Content`. Both require a safe file name and a nonempty file of at most 20 MiB. The node sends an in-memory multipart upload. Explicitly set the attachment visibility.

For URL mode, configure the exact HTTPS origin on the connection. Paths, wildcard domains, IP literals, credentials, private addresses and redirects are rejected as download destinations or origin settings as applicable. A file URL can include a path and query. If the download needs headers, use a static `fileUrlHeadersOrigin` matching the file origin and supply `fileUrlHeaders` as JSON. Accepted names are `Authorization`, `Accept` and non-routing `X-` headers. Never embed long-lived secrets in a Flow.

### Tags

| Node | Endpoint | Parameters | Default result |
| --- | --- | --- | --- |
| `searchTags` | `GET /tags/search` | **`departmentId`**, `searchVal`, `from`, `limit`, `rawQueryParams` | `zohoDesk.tags` |
| `listTicketTags` | `GET /ticketTags` | **`departmentId`**, `sortBy`, `from`, `limit`, `rawQueryParams` | `zohoDesk.tags` |
| `listTagsInTicket` | `GET /tickets/{ticketId}/tags` | **`ticketId`** | `zohoDesk.ticketTags` |
| `addTagToTicket` | `POST /tickets/{ticketId}/associateTag` | **`ticketId`**, `tags` | `zohoDesk.ticketTags` |
| `removeTagFromTicket` | `POST /tickets/{ticketId}/dissociateTag` | **`ticketId`**, `tags` | `zohoDesk.ticketTags` |
| `replaceTicketTags` | `PATCH /tags/{tagId}/replace` | **`tagId`**, **`replacementTagId`** | `zohoDesk.ticketTags` |

`addTagToTicket` and `removeTagFromTicket` require a nonempty JSON array of tag names. `replaceTicketTags` accepts the tag ID to replace and the replacement tag ID.

### Contacts

| Node | Endpoint | Parameters | Default result |
| --- | --- | --- | --- |
| `getContact` | `GET /contacts/{contactId}` | **`contactId`**, `include`, `rawQueryParams` | `zohoDesk.contact` |
| `listContacts` | `GET /contacts` | `include`, `from`, `limit`, `viewId`, `sortBy`, `fields`, `rawQueryParams` | `zohoDesk.contacts` |
| `createContact` | `POST /contacts` | `firstName`, **`lastName`**, `email`, `phone`, `mobile`, `secondaryEmail`, `title`, `type`, `ownerId`, `accountId`, `language`, `city`, `state`, `country`, `street`, `zip`, `description`, `facebook`, `twitter`, `additionalContactFields` | `zohoDesk.contact` |
| `updateContact` | `PATCH /contacts/{contactId}` | **`contactId`**, `firstName`, `lastName`, `email`, `phone`, `mobile`, `secondaryEmail`, `title`, `type`, `ownerId`, `accountId`, `language`, `city`, `state`, `country`, `street`, `zip`, `description`, `facebook`, `twitter`, `contactData` | `zohoDesk.contact` |
| `listTicketsByContact` | `GET /contacts/{contactId}/tickets` | **`contactId`**, `departmentId`, `from`, `limit`, `sortBy`, `dueDate`, `isSpam`, `include`, `rawQueryParams` | `zohoDesk.contactTickets` |

Create and update contact nodes expose common fields and a JSON payload field for Zoho-specific properties such as `cf`.

### Resolution

| Node | Endpoint | Parameters | Default result |
| --- | --- | --- | --- |
| `getTicketResolution` | `GET /tickets/{ticketId}/resolution` | **`ticketId`** | `zohoDesk.resolution` |
| `getResolutionHistory` | `GET /tickets/{ticketId}/resolutionHistory` | **`ticketId`**, `from`, `limit`, `rawQueryParams` | `zohoDesk.resolutionHistory` |
| `updateTicketResolution` | `PATCH /tickets/{ticketId}/resolution` | **`ticketId`**, **`content`**, **`isNotifyContact`** | `zohoDesk.resolution` |

`updateTicketResolution` updates `content` and can notify the contact with `isNotifyContact`.

## Safe Scope

The extension cannot delete contacts, attachments or resolutions, mark tickets as spam, merge tickets or move them to the trash. It does not expose administrative configuration APIs.

## Result Storage

Under **Where to Store the Result**, choose **Input** or **Context** and enter the path in **Input Key** or **Context Key**. Default paths use the `zohoDesk` namespace.

- `zohoDesk.ticket`
- `zohoDesk.tickets`
- `zohoDesk.reply`
- `zohoDesk.departments`
- `zohoDesk.agents`
- `zohoDesk.mailReplyAddresses`
- `zohoDesk.threads`
- `zohoDesk.conversations`
- `zohoDesk.comments`
- `zohoDesk.comment`
- `zohoDesk.attachments`
- `zohoDesk.attachment`
- `zohoDesk.tags`
- `zohoDesk.ticketTags`
- `zohoDesk.contact`
- `zohoDesk.contacts`
- `zohoDesk.contactTickets`
- `zohoDesk.resolution`
- `zohoDesk.resolutionHistory`

The active storage key determines the destination. Choose a dotted path with no blank or reserved segments. Invalid targets stop execution before outbound calls. Results above 60 KiB return `RESULT_TOO_LARGE` for reads. A confirmed large write can return a compact receipt containing its ID or ticket number. Resolve storage failures before retrying.

Request errors use the following shape. Status and recognized codes are optional. A throttled request may include `error.retryAfterSeconds`. A write whose outcome cannot be established returns `unconfirmed: true` alongside `error`. Check the record in Desk before trying again. The extension never automatically resends a write.

```json
{
  "error": {
    "message": "Zoho Desk request failed.",
    "status": 401,
    "errorCode": "INVALID_OAUTH"
  }
}
```

### Keeping multiple search results

To keep two Filter Tickets results in the same execution, select **Input** on both nodes and give each a different **Input Key**, such as `zohoDesk.tickets` and `zohoDesk.similarTickets`. If a result is missing, check that the node ran on the selected branch and that the next node reads the same path, including capitalization.

## Build

Use Node.js 22.14 or newer in the 22 LTS line and a shell with `tar` available. From the root of Cognigy/Extensions, enter the extension directory first. If you extracted the standalone source archive, start in the directory containing `package.json` and skip the first command.

```bash
cd extensions/zoho-desk
npm ci
npm run build
```

Keep npm lifecycle hooks enabled. The build compiles TypeScript, runs ESLint and TSLint, checks the extension structure and runs smoke and regression tests offline before creating `zoho-desk.tar.gz`. Using `--ignore-scripts` skips checks in `prelint` and `prezip`.

The tarball contains the compiled extension, package files, README, and `icon.png`.

## Example flows and verification

1. **Read-only lookup**. Start → List Departments → Filter Tickets with a known synthetic ticket number and `limit=1`. On Found, pass the first ticket ID to Get Ticket. On Not Found, ask for a different number. On Error, show a generic service message and retain only the safe code. Use a deliberately absent number to verify the empty branch.
2. **Ticket creation and a private comment**. Use only a sandbox with outbound notifications disabled. Create a ticket with subject `Demo issue`, a test department and `tester@example.invalid`. Check for an error or uncertain write before continuing. Use the returned ticket ID to add a comment with `isPublic=false`.
3. **Article import in an isolated store**. Configure Zoho Desk Articles with root `Demo Help`, path `Getting Started`, permission `ALL` and a prefix unique to this source. Import twice. Confirm unchanged content is skipped. Bind only the verified public store to a knowledge search flow.

The offline build uses synthetic responses for node routing, request payloads, concurrent token handling, uploads, article imports, cleanup and error handling. Use a dedicated test connection to validate the installed package in Cognigy. A successful local build does not verify connectivity to a live portal.

## Version Log

### 4.0.0

This is the first proposed community release of the Zoho Desk extension. It includes 28 workflow nodes, six lookup branches and the Zoho Desk Articles Knowledge Connector. Earlier versions are listed below for users of standalone packages.

Before upgrading, check the [Knowledge Connector restrictions](https://docs.cognigy.com/ai/agents/develop/knowledge-ai/knowledge-connectors#restrictions). A Directory upgrade to a version with Knowledge synchronization cannot be reverted to an earlier version. The rollback steps below apply to manual uploads.

### 0.5.1 - 2026-12-16

- Ticket lookups and updates check the returned ticket ID. Incomplete responses and errors no longer count as successful results. Comment searches follow short pages when more results are available.
- Automatic organization selection requires a single clear match. A timeout in one request no longer interrupts authorization for others.
- The connector verifies categories and article listings before cleanup, decodes HTML entities once and preserves Unicode characters across chunks. It checks tags before connecting and keeps the unique suffix when shortening a source name.
- Save the Self Client token outside the repository and any linked worktrees.

**Upgrading from 0.5.0**

Keep the previous package for rollback. Existing node types, connection fields and source identifiers are unchanged. Recheck the selected organization and test a read before enabling writes. If automatic discovery reports an ambiguous response, set the exact organization ID on the connection. Saved chunk sizes from 2001 through 3000 will use 2000. Save an in-range value when editing the connector. Content and chunking changes can trigger reindexing on the next sync.

### 0.5.0 - 2026-12-16

- Concurrent requests share token renewals and organization lookups. A read can be retried once after Zoho rejects an expired token.
- Article imports default to public content. The connector checks publication, category, version and audience before indexing and limits cleanup to the verified selection.
- Attachment size and download origin limits apply. Nodes check storage settings before sending requests and return sanitized errors.

**Upgrading from 0.4.1**

1. Keep the prior upload package and record non-secret flow settings. Pause scheduled imports. Test this package in a separate project. A project snapshot does not protect Knowledge content.
2. Keep the existing node types, six child branches and `zoho-desk-oauth` connection type. If the editor caches the old fields, create a new connection and explicitly rebind the test nodes. Choose the correct organization. Remove custom base URL overrides.
3. Review both storage keys. A Context node now honors `contextKey` even if a hidden Input Key exists. Update flows that read raw errors to use the [documented error fields](#result-storage). Configure allowed file origins before enabling URL downloads.
4. An empty permission now selects public articles. Create a fresh, audience-specific Knowledge Store and reimport before switching readers. Version 0.5.0 leaves previous source IDs alone. Combining old and new sources can produce duplicates and expose previously indexed restricted content.
5. Confirm lookup branches and article results before cutover. To roll back, return readers and flows to the prior store, package and connection. Retire old sources only after an access review.

### 0.4.1 - 2026-12-15

The Self Client helper now saves the refresh token to a new private file. Supply the client secret and grant code through environment variables and pass `--output-file`.

### 0.4.0 - 2026-07-02

The Zoho Desk Articles Knowledge Connector imports published help-center articles as plain text and removes stale sources within the selected scope. You can select categories by name and path or specify IDs to resolve duplicate names.

### 0.3.10 - 2026-06-26

List Ticket Comments returns the newest comments first and supports filtering by author type. Use separate result keys to keep multiple Filter Tickets results.

### 0.3.9 - 2026-06-26

Ticket searches now write only to the configured key. Set a different **Input Key** on each node to keep both results.

### 0.3.8 - 2026-06-26

This version was withdrawn because ticket searches also wrote to an extra key. Upgrade to 0.3.9 or later.

### 0.3.7 - 2026-06-26

Later nodes can read the latest search result from a nested Input or Context path in the same execution.

### 0.3.6 - 2026-06-26

Repeated searches replace the previous Input result at the selected key.

### 0.3.5 - 2026-06-26

Ticket lookups again follow the selected Found, Not Found or Error branch.

### 0.3.4 - 2026-06-26

Follow-up nodes receive the latest ticket search result without an intermediate empty value.

### 0.3.3 - 2026-06-25

Repeated searches request fresh results. Nodes validate numeric values, attachments and tags before contacting Zoho and report errors consistently. The Self Client helper limits how long it waits to exchange a grant code.

### 0.3.2 - 2026-06-22

The first standalone package introduced regional OAuth connections, automatic organization discovery and ticket workflows with separate lookup branches. It also covered departments, agents, sender addresses, conversations, comments, attachments, tags, contacts and resolutions.

## References

- Cognigy Extensions: https://docs.cognigy.com/ai/for-developers/extensions
- Cognigy extension-tools: https://www.npmjs.com/package/@cognigy/extension-tools
- Freshdesk reference extension: https://github.com/Cognigy/Extensions/tree/master/extensions/freshdesk
- Zoho Self Client overview: https://www.zoho.com/accounts/protocol/oauth/self-client/overview.html
- Zoho Self Client authorization-code flow: https://www.zoho.com/accounts/protocol/oauth/self-client/authorization-code-flow.html
- Zoho Desk API: https://desk.zoho.com/DeskAPIDocument
- Zoho Desk list articles: https://desk.zoho.com/DeskAPIDocument#Articles_Listarticles
- Zoho Desk get article: https://desk.zoho.com/DeskAPIDocument#Articles_Getarticle
