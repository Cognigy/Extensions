# Salesforce

Integrates Cognigy.AI with Salesforce (https://www.salesforce.com)

This Extension communicates with the Salesforce REST API using axios.

> **WARNING** This Extension is a replacement for the deprecated "Salesforce CRM" Extension. As this new Extension uses both Basic and OAuth2 authentication, the old Connections cannot be used anymore. Updating to this new "Salesforce" Extension results in migrating from the old one. If you still want to upload and use the deprecated "Salesforce CRM" Extension, please find the latest release here: https://github.com/Cognigy/Extensions/releases/tag/salesforce-crm423

### Connections

**OAuth2**

- consumerKey
- consumerSecret
- instanceUrl
  - Your Salesforce **My Domain** URL, such as https://cognigy.my.salesforce.com (Setup > My Domain). A URL copied from the browser also works: the Setup domain (`.my.salesforce-setup.com`), the Lightning domain (`.lightning.force.com`), paths and trailing slashes are fixed automatically. A Cognigy or CXone URL is rejected with a clear message.

**Connected App checklist (Client Credentials Flow)**

1. Enable OAuth Settings. The **Callback URL** is required by the form but is not used by this flow: any https URL works. You don't need a Cognigy Endpoint for it.
2. Enable **Client Credentials Flow** and set a **Run As** user (Manage > Edit Policies, or the **Policies** tab of an External Client App). The Run As user needs API access, plus the Knowledge User licence and read access to the Knowledge object and its fields if you use the Knowledge Connector.
3. Select at least the **Manage user data via APIs (api)** OAuth scope.
4. Copy the Consumer Key and Secret into the Cognigy connection. New or changed Connected App settings can take a few minutes to apply.

If the token request fails, the error names the reason Salesforce gave. For example, `invalid_grant: no client credentials user enabled` means no Run As user is set.

Please read the following official Salesforce guide in order to create a "Connected App" that provides the Consumer key and Consumer secret that are used as client Id and client Secret in this type of authentication: https://help.salesforce.com/s/articleView?id=sf.connected_app_client_credentials_setup.htm&type=5

**AWS S3** (only for the **Upload Attachment to Case** Node)

- accessKeyId
- secretAccessKey
- region
- bucketName
  - The bucket that stores the files users upload in Webchat (the storage of the Endpoint's file upload). Use keys that can only read this bucket (`s3:GetObject`). The node reads only the single file named at the end of each attachment URL, and refuses keys that contain a path.

### Nodes

All Nodes use the **Salesforce Connected App** connection and store their result in the Input or Context key chosen under *Storage Option*.

**Query**

Runs a SOQL query, e.g. `SELECT Id, Name FROM Account WHERE Name = 'Acme'`. Large results are fetched in pages, up to *Maximum separate fetches* (8 by default). Branches: *On Found* and *On Empty Result*.

**Search Contact**

Finds the newest Contact whose chosen field (e.g. `Email` or a custom field) matches the given value (SOQL `LIKE`, so `%` and `_` work as wildcards, e.g. `%@example.com`), and returns the full Contact record. Branches: *On Found*, *On Not Found* and *On Error*. *On Error* receives authentication and query errors, so a failing call no longer looks like an unknown customer. *On Not Found* clears the result key, so a Contact from an earlier search is not reused.

**Create Case**

Creates a Case with *Status*, *Origin*, *Subject* and *Description*, plus any other Case fields as JSON under *Additional Case Details*. *Status* and *Origin* are picked from the values configured in Salesforce. Branches: *On Success* and *On Error*.

**Get Case**

Retrieves a Case by its Case Number. Branches: *On Success* and *On Error*.

**Entity Request**

Creates, retrieves, updates or deletes a record of any object (e.g. `Contact`, `Account` or a custom object) by its Id. The *Salesforce API Version* can be changed under *API Version Settings*. Branches: *On Success* and *On Error*.

**Upload Attachment to Case**

Uploads files the user shared in the conversation to a Case, as Salesforce Files linked to the Case (`ContentVersion` and `ContentDocumentLink`).

- *Salesforce Case ID*: the 18-character record Id that starts with `500` (not the Case Number), e.g. from Create Case.
- *Attachments*: a list of `{ "name", "url", "type" }` objects, `{{input.data.attachments}}` by default. Each file is read from the AWS S3 bucket through a presigned URL.
- Allowed types: PDF, DOC, DOCX, JPEG, JPG and PNG. Files over *Max File Size (MB)* (10 by default) are skipped.
- Branches: *All Uploaded*, *Partial Upload* (some files failed) and *Upload Failed*. The result has `uploaded` (with each file's `contentDocumentId`), `errors`, and the counts `totalCount`, `uploadedCount` and `errorCount`.


### Knowledge Connector: Salesforce Knowledge

Imports published Salesforce Knowledge articles into a Cognigy Knowledge Store and keeps them in sync. Requires Cognigy.AI v2026.5.0 or later (Knowledge Connector syncing).

**Setup**

1. Choose the **Salesforce Connected App** connection.
2. Leave **Knowledge Object** on `auto` to use `Knowledge__kav` (or `Knowledge_Article__kav`), or the only Knowledge object the user can read. If the org has several, type the API name of the one to import (e.g. `Knowledge__kav`). Connector fields are plain text inputs because Cognigy does not load dropdown options for Knowledge Connector fields, so the values are checked when the sync runs. A wrong object, record type or field name stops the sync with the valid names listed in the error, and the existing knowledge is kept. Find the names in Salesforce under Setup > Object Manager > Knowledge.
3. Optionally type an **Article Record Type** (the API name, e.g. `Support_KB`, or its label) to import only that type. `all` (the default) imports every type, and `master` imports articles with no record type. A name that does not exist fails the sync and lists the record types the user can see. A knowledge base kept as a record type in a shared Knowledge object (one `__kav` object, several record types) is imported on its own this way. Changing it later removes the sources of the other types on the next full sync, within the **Max Deletions (%)** safety limit.
4. Optionally type the **Content Field** (the article body, e.g. `Answer__c`) and the **Summary Field** (e.g. `Summary`) as API names. Leave Content Field on `auto` to import every custom long text and rich text field, and Summary Field on `none` for no summary chunk. Names are checked against `[A-Za-z_][A-Za-z0-9_]*` and the object's fields before any query runs.

Before every sync the connector checks the configured fields against the object. A Summary, Content or Additional Content field the object doesn't have stops the sync, and the error lists the text fields it does have. Manager-only fields the object doesn't have are skipped with a warning that lists the same fields, so one org without them still syncs.

**Is a Summary field required?** No. The connector imports the chosen fields as text chunks and Knowledge AI searches them by meaning (embeddings), not by keyword on the Summary field. A summary written in the words customers use is imported first, as its own short chunk, which can improve matching. Long answers come from long chunks: lower **Chunk Size** under Sync Settings for shorter answers.

Each article becomes up to 2 Knowledge Sources:

- **Agent source** from the **Summary**, **Content** and **Additional Content Fields**. Add **Agent Knowledge Tags** (none by default), e.g. `agent`, to tag every agent source.
- **Supervisor source** from the **Supervisor / Manager Content Fields** (e.g. `Manager_Actions__c`, `Manager_scripting__c`), tagged with the **Supervisor Knowledge Tags** (`supervisor` by default). Only created when the article has content in those fields. A field can't be both agent content and manager-only: the sync stops with an error instead of importing it into agent sources.

Tags are optional. **Also Tag With Salesforce** adds tags taken from each article: its record type (`Support KB` becomes `support-kb`), its data categories (the `All` root is skipped), or both (the default). Choose *Nothing* to add no Salesforce tags. Tags are lowercased and spaces become hyphens. Filter the Knowledge search by tag to give agents and supervisors, or one knowledge base and another, different views of the same article. Changing a tag setting, or an article's record type or categories, updates its sources on the next sync.

**How a sync works**

- Queries `PublishStatus = 'Online'`, `IsLatestVersion = true` articles in the configured language from the chosen `__kav` object. `auto` uses `Knowledge__kav` (or `Knowledge_Article__kav`), or the only Knowledge object the user can read.
- Converts rich text to Markdown (headings, lists, tables, links), one section per field, and imports plain long text as written, and splits it into chunks at field and paragraph boundaries. Every chunk starts with the article title, and stores `articleNumber`, `role`, `url`, `section` and `language` as metadata.
- Unchanged articles are skipped (content hash) without an API call, so only new and changed articles are re-imported, and a long sync spends its time on them.
- Articles no longer published are deleted in Full mode, but never more than **Max Deletions (%)** of the store in 1 sync, and never when the sync stopped early or most articles failed.
- A sync stops starting new articles after **Max Sync Duration** (12 minutes by default, Cognigy stops connector runs after 15). The next sync continues.
- If an article fails to import, its half-written source is removed so the next sync imports it again. An article that would need more than 1000 chunks (Cognigy's limit per source) is reported as failed instead of being cut short: raise **Chunk Size** or import fewer fields.

The Connected App user needs read access to the Knowledge object and every configured field (field-level security).
