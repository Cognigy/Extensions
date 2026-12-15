# Atlassian Confluence

Connect [Confluence](https://www.atlassian.com/software/confluence) to Cognigy.AI 2026.5.0 or later. Use the [Knowledge Connector](#confluence-knowledge-connectors) for synchronization or the [Flow Nodes](#confluence-flow-nodes) to look up live content. Both use a [Confluence Connection](#confluence-connection).

## Upgrading from 6.0.0

Existing connections, nodes and connectors retain their identifiers. The gateway, label and PDF toggles default to off. Keep the Space Key empty to retain an existing page or folder selection. Review the configured HTTPS site before the first sync. Updated hashing and chunking can trigger a one-time reindex. Allow enough Knowledge Chunk capacity for the first run.

Saved Search and Get All Pages nodes without the new fields retain storage HTML and their previous ordering when the response fits. Search uses the provider's default batch size in this case. Search removes query strings and fragments from provider links to avoid storing a second copy of the user's query. Migrate flows that read `_links.next` to `nextCursor`. Get All Pages returns at most 100 pages and the serialized result limit is 450,000 bytes. Recheck these limits when migrating flows that expected unbounded output. Saving new content settings can select the smaller limits below.

## Confluence Flow Nodes

| Node | Default key | Behavior |
| --- | --- | --- |
| Test Connection | confluence.connectionTest | Separate profile, space list and page list checks. No account data is returned. |
| Get Spaces | confluence.spaces | Up to 25 spaces by default, configurable from 1 to 100. Returns results, size, hasMore and nextCursor. Pass nextCursor in Cursor to continue. |
| Inspect Tree | confluence.tree | A numeric space ID lists pages with parentId and parentType where available. A full page or folder URL lists descendants. Use nextCursor for further results. This node reads metadata only. |
| Get Page | confluence.page | Enter a numeric ID, a full URL containing /pages/ID or a viewpage.action URL with pageId. Requests always use the selected Connection. |
| Get Child Pages | confluence.childPages | Lists direct child pages by parent page ID or URL. Other item types are skipped. A cursor can lead to an empty final batch when only non-page items remain. |
| Get Attachments | confluence.attachments | Lists the page's attachment metadata and site links. Uses authenticated viewer access for downloads. File bodies are never downloaded by the node. |
| Get All Pages | confluence.pages | Returns an array of pages. One or more comma-separated space keys are required. The existing field key space is preserved. |
| Search | confluence.result | Returns the CQL search response. A blank Space Keys filter searches all spaces visible to the account. |

Use **Input** (default) or **Context** in Storage Option. New Search and Get All Pages configurations default to five pages, with a maximum of 100. Search reads one batch. Pass **nextCursor** in **Cursor** with the same query, filters and order to continue. If the result omits pages because of the size limit, retry with a smaller batch. A cursor is only returned when it can resume after the last returned page. Nodes with no sort setting keep ID order. Search offers relevance as an option and defaults to ID order. Search and Get All Pages support title, modification date, ID and the Confluence default order. Labels matches any of the comma-separated Confluence labels. Get Child Pages and Get Attachments default to 25 and provide nextCursor for continuation. Get All Pages follows continuation cursors up to the configured overall limit. Get Spaces and Get All Pages deduplicate IDs while paging. Use a URL relative to the Confluence site if the API omits the site origin from its links.

Use **Content Format** on Search, Get All Pages or Get Page. Choose Metadata only, Plain Text, Markdown, HTML or the existing Include Page Content setting. Search stores converted output in body.plainText.value or body.markdown.value. Get Page and Get All Pages use textBody or markdownBody. Plain Text and Markdown process up to one million code points of storage per page before applying the output limit. Turn on **Include Labels** in Get Page to retrieve shared labels independently of the content format.

**Include Page Content** defaults to on for Search and Get All Pages and off for Get Page. When enabled the default maximum is 5,000 Unicode code points per page, including Confluence storage markup. Search stores this in body.storage.value. Get Page and Get All Pages use htmlBody. When shortened, markup may be incomplete. Content can be omitted to stay within the 450,000-byte serialized result limit. Check contentTruncated and Debug Mode before using partial results. When requested HTML is missing, Search sets `contentTruncated` on the item and `truncated` on the response.

Enable **Debug Mode** to write the latest diagnostic summary to confluence.debug in the same location as the result. Reserve this path for diagnostics. The report excludes credentials, query text and page content. An empty array with HTTP 200 means no visible matches were returned. The profile probe can be inconclusive if the profile endpoint is unavailable. The Test Connection result reports the three checks separately. A list check can succeed with zero visible records.

JSON GET requests have a six-second per-attempt limit. Each Flow Node shares a 17-second request budget. Background imports use a separate budget per GET. HTTP 429, 502, 503 and 504 may be retried twice within budget, respecting Retry-After. Writes to Knowledge AI are never retried automatically by this extension.

## Confluence Knowledge Connectors

Create a Confluence Knowledge Connector in a Knowledge Store. Start with one visible page and review the imported sources before scheduling synchronization. Keep the connection and source on the same tenant.

| Import | Confluence URL | Space Key | Scope |
| --- | --- | --- | --- |
| Single page | `https://example.atlassian.net/wiki/spaces/DOC/pages/123` | Empty | Turn **Extract Descendants** off. |
| Page tree | Same as above | Empty | Turn **Extract Descendants** on (default). Includes the starting page. |
| Folder | `https://example.atlassian.net/wiki/spaces/DOC/folder/456` | Empty | Always reads descendants of the folder. |
| Whole space | `https://example.atlassian.net` | `DOC` | All visible current pages across all levels, including separate roots. |

For a tree or folder, **Maximum Depth** is 1–5 levels (default 5). Only pages become sources. For a space, depth and the descendants toggle have no effect. Use one key per connector. Do not combine a key with a page or folder URL. With a configured Domain, the space URL can be blank if the original site is known or provided by Confluence in the response links. Supply the site URL to ensure usable citations.

**Use Atlassian Cloud Gateway** is off by default. For a scoped token, enable this option. The connector looks up the Cloud ID anonymously at `/_edge/tenant_info` when given an Atlassian site. An explicit gateway Domain must match that ID. A site alias returned by Confluence must resolve to the same Cloud ID. A Space Key and gateway can also be used without entering a site URL. For direct authentication, disable the toggle and use the matching site Domain.

### Filter by Confluence label

Press Enter after each label. If **Include Labels** contains any entries, the page must match at least one of them. **Exclude Labels** rejects a page and its PDFs if any excluded label matches, even if another label qualifies. Leave both lists empty to use the original import path. Enter the original Confluence label names. Filtering is independent of tag synchronization and fixed Source Tags.

With filters enabled, Confluence evaluates the [label conditions](https://developer.atlassian.com/cloud/confluence/cql-fields/#label) using [REST v1 content search](https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-content/#api-wiki-rest-api-content-search-get). Search requires `search:confluence` (classic) or `read:content-details:confluence` (granular) in addition to the applicable resource permissions.

For a space the search runs directly against the space key. For a page tree or folder the connector first reads the hierarchy down to Maximum Depth and searches batches of page IDs. Children qualify individually, even when their parent is excluded. No page content or PDFs are requested until the entire selection is available. The connector checks the current v2 page status and repeats the CQL selection for the ID after reading each page and extracting each PDF. A failed check skips that item and prevents cleanup. These checks add requests. Indexing lag and changes after the check are still possible. **Filters and tags do not enforce access permissions.**

Changing filters can remove previously imported sources on a successful nonempty sync. If the selection is incomplete the import stops before any writes. If a filter returns zero pages and existing sources are present, the connector reports an error and retains those sources. Previously imported content may remain searchable. Use permissions to control access.

For example, enter `guide` and `policy` in Include Labels and `draft` in Exclude Labels. A policy page marked as a draft is excluded. A page with neither inclusion label is also excluded. The connector does not offer a separate condition for unlabeled pages.

### Text and tags

The connector converts storage markup to Markdown using [Turndown](https://www.npmjs.com/package/turndown). It handles formatted text, tables, lists, panels, expandable sections, tasks and image captions. H1 and H2 start sections. The page title and heading hierarchy count toward the 2,000-character chunk limit. Long sections split at paragraph, line, word and then character boundaries. A source may contain at most 1,000 chunks. See [Cognigy Knowledge Chunks](https://docs.cognigy.com/ai/agents/develop/knowledge-ai/knowledge-chunk/knowledge-chunk).

**Source Tags** apply to every source from this connector. **Sync Confluence Labels to Source Tags** is off by default. When enabled it combines shared global labels from each page with the configured tags. The connector lowercases label text, removes accents, replaces unsupported characters with hyphens and removes duplicates. An unusable label, lookup error or more than 50 distinct tags fails that page and skips its PDFs. Removing a label removes its tag at the next successful update unless another label or fixed tag still supplies it. Disabling label sync restores configured tags. Manual edits to individual source tags may be overwritten.

### PDF attachments

**Include PDF Attachments** is off by default. Enable it to import every current PDF attached to an included page, including files that are not embedded. A page with only a file macro can still produce PDF sources. Each file becomes a separate source with the parent page's tags. Chunks contain the file name, PDF page number, preview URL and parent page URL. Source identity uses both page and attachment IDs. A download is pinned to the listed file version when available.

The connector uses [unpdf](https://www.npmjs.com/package/unpdf) to extract embedded text. It performs no OCR. Pages without text in an otherwise readable PDF are skipped. Files with no extractable text produce a single aggregated console warning per sync with up to five source identifiers. No empty source is created. If a fully parsed replacement contains no text, the corresponding old PDF source is removed after an otherwise successful run. When only textless files remain, only their matching PDF sources can be removed. Encrypted, corrupt or oversized files still count as failures. Limits per file are 10 MiB, 500 PDF pages and 1,000 chunks. Download and extraction each have a 30-second budget. Extraction checks elapsed time between operations and cannot interrupt a single long parser operation. Import only trusted files. PDF processing adds requests, runtime and indexed chunks. Each sync downloads eligible attachments again to determine whether their extracted content changed.

### Synchronization and recovery

The connector validates the page list, reads up to three pages at a time and writes sources sequentially. A content hash covers source name, configured tags, text and chunk metadata. [Cognigy upserts](https://docs.cognigy.com/ai/for-developers/knowledge-connector/upsertKnowledgeSource) can refresh labels without rewriting unchanged chunks.

An invalid selection or incomplete inventory stops the import before writing. If the last batch is full and the API supplies no explicit end or total, the connector confirms the inventory once using a different batch size and compares all IDs. Each page must still have its expected ID and current status when read. A failed page, file or chunk write is reported at the end so other items can still be imported. The run reports counts and up to eight failed targets. A newly empty page is skipped. A previously indexed page that unexpectedly becomes empty counts as a failure. Resolve the cause and resynchronize. Confirm indexing in the store.

The first upsert for new or changed content stores a temporary incomplete description. A metadata update clears it only after all chunks have been acknowledged. A failed confirmation blocks cleanup. On the next sync the stored description distinguishes an interrupted write from a lost reply after completion. It never blindly retries the rejected chunk. The next sync rebuilds a marked source or one with a different chunk count from the beginning. A recovery digest forces replacement even when Cognigy retained the expected count and the original hash. The digest stays stable on later runs so unchanged chunks are skipped. A declined rebuild still counts as a failure and prevents cleanup.

Check the affected sources manually if the marker could not be saved, a process terminated before writing the marker, or a previous connector version left an unmarked partial source. The SDK cannot detect missing chunks when the stored count and hash both look complete. The connector does not verify asynchronous indexing.

A document over 1,000 chunks fails locally before a source write. Split it into smaller documents. On a failed chunk write, check the source ID and chunk position in the summary. **Prepared** counts chunks for sources ready to write, including unchanged sources. **Acknowledged** counts successful chunk calls, including any partial source. Rejected calls and unattempted chunks are different quantities. Only explicit quota signals are identified as such. For an ambiguous failure, check organization usage in Admin Center, validate source metadata and fix the underlying error before retrying. The connector has no API for reading the remaining license allowance.

General cleanup requires a complete, nonempty import. A successful sync removes sources missing from this connector's inventory, including items outside a narrowed scope, inaccessible items and previously indexed PDFs when PDF import is turned off. An incomplete sync keeps earlier writes and may leave stale material. If cleanup itself fails, confirmed deletions cannot be rolled back. Review the store promptly after permission changes. **Confluence permissions are not copied to Cognigy.** Restrict access to the store and the agents that use it.

## Confluence Connection

Store the account email and its API token in the Connection's **Email** and **Key** fields. Configure a trusted HTTPS **Domain** without a trailing `/wiki`. Flow Nodes use the configured Domain. For a scoped token use `https://api.atlassian.com/ex/confluence/{cloudId}`. For supported direct authentication use the site, for example `https://example.atlassian.net`. Never embed credentials in URLs or Flow fields.

Grant the service account view access only to the intended spaces, pages and attachments. For a scoped token check the permissions for the operations you enable. Relevant granular read scopes include [pages](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/) (`read:page:confluence`), [spaces](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-space/) (`read:space:confluence`), [descendants](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-descendants/) (`read:hierarchical-content:confluence`) and [attachments](https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-content---attachments/#api-wiki-rest-api-content-id-child-attachment-attachmentid-download-get) (`read:attachment:confluence`). These are operation-specific examples. Search and additional probes may need other scopes.

## Build and tests

Use Node.js 22.22.0 or later, npm 11.9.0 or later and tar in a fresh source directory. Run `npm ci` and `npm run build`. The latter runs type checking, lint, compilation, mocked tests, compatibility checks and packaging. Upload only `confluence.tar.gz` using Update for an existing installation. Tests use synthetic data and generated PDF documents. They do not connect to a tenant.
