# Camunda

Starts a [Camunda](https://camunda.com/) 8 process from a Cognigy.AI conversation. Camunda is the process orchestration platform based on BPMN.

With this Extension, an AI Agent can hand over the outcome of a conversation to a business process in Camunda 8, either SaaS or Self-Managed. A typical example is an insurance claim: the AI Agent collects the details of the damage from the customer, and the **Start Process** Node passes these details to Camunda, where a BPMN process takes over the further handling of the claim, such as assigning an adjuster, checking the policy or sending confirmations.

The Extension is built for one thing: the **Start Process** Node starts a Camunda process through the HTTP Webhook connector. It has no Node for reading the status of a process and none that is designed to send messages to a process that is already running.

## How it works

Camunda 8 can start processes from external systems through an [HTTP Webhook inbound connector](https://docs.camunda.io/docs/components/connectors/protocol/http-webhook/). When a BPMN process contains a start event that uses the **Webhook Start Event Connector**, Camunda activates a unique URL for it when the process is deployed (it can take a few seconds until the connector runtime has picked up a new deployment, and until then the URL answers `404`). Every request that passes the authorization of the webhook and its optional **Activation condition** starts a new process instance. Inside the connector, the request is available as `request.body`, `request.headers` and `request.params`. It only becomes process variables through the **Result variable** or the **Result expression** of the start event (section *Output mapping*).

This Extension calls exactly such a webhook:

1. The Flow reaches the **Start Process** Node.
2. The Node builds the webhook URL from the `baseUrl` stored in the Camunda Connection and the **Webhook ID** of the Node.
3. The Node builds the JSON payload from the current conversation (`sessionId`, `userId`, `URLToken`), the configured **Text** and the configured **Data**. CognigyScript in these fields, such as `{{input.text}}` or `{{context.claim.amount}}`, is resolved before the request is sent.
4. The Node sends the payload as an HTTP `POST` request with an `Authorization: Bearer <API key>` header to Camunda.
5. Camunda checks the API key, starts the process instance and answers immediately (with the default *Asynchronous* **Response mode**, see the prerequisites below).
6. The Node stores the response (or the error) in the Input or Context object and continues the Flow with the **Process Started** or the **Failed** child Node.

```
Cognigy.AI Flow                                  Camunda 8
┌────────────────────┐   POST + Bearer token    ┌────────────────────────┐
│ Start Process Node │ ───────────────────────▶ │ Webhook inbound        │
│                    │                          │ connector              │
│                    │ ◀─────────────────────── │   └─▶ BPMN process     │
└─────────┬──────────┘   HTTP status + body     └────────────────────────┘
          │
          ├── Process Started (2xx)
          └── Failed (error / non-2xx)
```

Because `sessionId`, `userId` and `URLToken` are always part of the payload, they can be mapped into process variables, so that the Camunda process knows which conversation it belongs to (see *Payload* below). This allows the process, for example, to send a message back into the same conversation later on through the Cognigy.AI [Inject or Notify API](https://docs.cognigy.com/ai/agents/deploy/endpoints/inject-and-notify) of the Endpoint identified by the `URLToken` (this works for the Endpoint types that support Inject and Notify, see the linked page).

## Prerequisites in Camunda

1. A Camunda 8 cluster, either SaaS or Self-Managed.
2. A deployed BPMN process with a start event of the type **Webhook Start Event Connector**.
3. API key authorization on the webhook, see [API key authorization](https://docs.camunda.io/docs/components/connectors/protocol/http-webhook/#how-to-configure-api-key-authorization) in the Camunda documentation. In the section **Authorization** of the start event, set **Authorization type** to *API key* and configure:
   - **API key:** `{{secrets.COGNIGY_WEBHOOK_KEY}}`. Store the key as a [cluster secret](https://docs.camunda.io/docs/components/saas/clusters/manage-secrets/) in Camunda rather than typing it into the field (the tab is called **Connector secrets** before Camunda 8.10). `COGNIGY_WEBHOOK_KEY` is only an example name; from Camunda 8.10 on, you can also write `=camunda.secrets.COGNIGY_WEBHOOK_KEY`. Enter the same key as `apiKey` in the Cognigy Connection. For Self-Managed, see [connector secrets configuration](https://docs.camunda.io/docs/self-managed/components/connectors/connectors-configuration/#secrets): from Camunda 8.9 on, the default prefix for secrets that come from an environment variable is `SECRET_`, so by default the variable for `{{secrets.COGNIGY_WEBHOOK_KEY}}` is `SECRET_COGNIGY_WEBHOOK_KEY`. The `=camunda.secrets.` syntax doesn't read these variables: in Self-Managed, it needs a secret store that your operator has configured.
   - **API key locator:** `=split(request.headers.authorization, " ")[2]`. This is the default of the connector. It reads the key from the `Authorization: Bearer <key>` header that the Extension sends.
   - Don't use another authorization type, in particular not JWT: the Connection stores one static token that is never refreshed, so a JWT from an identity provider stops working when it expires, and every call then fails with `401`. Leave **HMAC authentication** (section **Authentication**) disabled as well: the Extension doesn't sign its requests, so every call would fail with `401`.
4. **Response mode** of the webhook (Camunda 8.9 and later; earlier versions always answer asynchronously): keep the default *Asynchronous*. In *Synchronous* mode, the call only returns when the whole process instance has finished. A process that runs longer than Camunda's own request timeout or the 19-second timeout of the Extension ends in the **Failed** child although it was started, and a process that waits for a user task, a message or a longer timer can't finish in time. See [Response mode](https://docs.camunda.io/docs/components/connectors/protocol/http-webhook/#response-mode) in the Camunda documentation.
5. The webhook URL, which consists of the `baseUrl` for the Connection and the **Webhook ID** for the Node (see [Connection](#connection)). The **Webhook ID** is the property of the same name in the section **Webhook configuration** of the start event.
   - **Camunda 8 SaaS:** Once the process is deployed, select the start event and open the **Webhooks** tab of the properties panel (in Web Modeler, or in Camunda Hub since Camunda 8.10). It lists the URL for every cluster the process is deployed to. Everything before `/inbound/` is the `baseUrl`, the last part is the **Webhook ID**.
   - **Self-Managed:** The **Webhooks** tab is only available in SaaS. Build the URL from the base URL of the connectors, the context path (only if one is configured, there is no default context path) and the **Webhook ID**: `http(s)://<connectors host>[/<contextPath>]/inbound/<Webhook ID>`.

## Connection

The Connection stores the base URL of the Camunda connectors and the API key. The **Webhook ID** is not part of the Connection but a field of the **Start Process** Node, so one Connection can be used for all webhooks of a cluster that share the same API key, which is the case if their start events refer to the same secret. A webhook with a different API key needs its own Connection.

The URL of a webhook is made up of the `baseUrl` and the **Webhook ID**:

```
<baseUrl>/inbound/<Webhook ID>
```

| Field | Description | Example |
|-------|-------------|---------|
| baseUrl | The address of the Camunda connectors, without `/inbound/` and the **Webhook ID**. Camunda 8 SaaS: everything before `/inbound/` in the URL of the **Webhooks** tab, typically `https://<region>.connectors.camunda.io/<clusterId>`. Self-Managed: `http(s)://<connectors host>`, followed by `/<contextPath>` if a context path is configured. It must start with `https://` or `http://` (use `https://`, see *Self-Managed*) and must not contain whitespace, invisible or control characters inside it (leading and trailing whitespace is removed), backslashes, a user name or password, a query string (`?`) or a fragment (`#`), or `.` and `..` path segments. A trailing `/` is ignored. The full webhook URL from the **Webhooks** tab is rejected: remove `/inbound/<Webhook ID>` from it. | `https://bru-2.connectors.camunda.io/11111111-2222-3333-4444-555555555555` |
| apiKey | The API key. It is sent in the `Authorization: Bearer <API key>` header and must be the same key that is configured as **API key** on the webhook (the value of the secret, if you stored it as a cluster secret). Leading and trailing whitespace is removed. It must consist of visible ASCII characters without spaces, so enter it without the word `Bearer`. | `my-secret-api-key` |

For example, the webhook URLs in the first column are split up into the values in the other two columns:

| Webhook URL | `baseUrl` (Connection) | **Webhook ID** (Node) |
|-------------|------------------------|-----------------------|
| `https://bru-2.connectors.camunda.io/11111111-2222-3333-4444-555555555555/inbound/my-webhook-id` (Camunda 8 SaaS) | `https://bru-2.connectors.camunda.io/11111111-2222-3333-4444-555555555555` | `my-webhook-id` |
| `https://camunda.example.com/connectors/inbound/my-webhook-id` (Self-Managed with the context path `/connectors`) | `https://camunda.example.com/connectors` | `my-webhook-id` |
| `https://camunda.example.com/inbound/my-webhook-id` (Self-Managed without a context path) | `https://camunda.example.com` | `my-webhook-id` |

The Node checks the `baseUrl`, the `apiKey` and the **Webhook ID** before it sends anything. If one of them is missing or invalid, no request is sent and the Flow continues with the **Failed** child. The API key and the data of the conversation go to the host in the `baseUrl`, whichever it is, so only enter the address of your own Camunda installation there. The Node doesn't follow redirects: if that address answers with a redirect (for example a `301` or `308` from `http://` to `https://`), the Flow continues with the **Failed** child, so enter the final address.

### Self-Managed

- Use `https://` if possible. With `http://`, the API key and the conversation data are sent unencrypted, so use it only inside a trusted network.
- The Extension runs inside Cognigy.AI, so the connectors have to be reachable from there. The Cognigy.AI documentation lists connections to services on private IP address ranges as unsupported in Cognigy Serverless, the runtime that executes Extensions, and recommends a publicly accessible endpoint instead (see [Unsupported Extension Design Patterns](https://docs.cognigy.com/ai/for-developers/extensions#unsupported-extension-design-patterns)). If your Camunda is only reachable on a private network, check with a test call that your Cognigy.AI installation can reach it.
- The certificate of an `https://` address has to be trusted by the Cognigy.AI runtime that executes the Extension. A self-signed certificate or one from a private certificate authority isn't trusted by default, and the call ends in the **Failed** child.
- The **Webhook ID** is always sent as one path segment, so a **Webhook ID** with a `/` in it is rejected. Webhook URLs with more than one path segment after `/inbound/`, such as the ones for physical tenants in Camunda 8.10, aren't supported. A `baseUrl` whose path ends in `/inbound/<name>` is taken for a pasted webhook URL and rejected, so a context path of that shape can't be used.

## Node: Start Process

Sends a `POST` request with a JSON payload to the configured inbound webhook connector and thereby starts a Camunda process.

### Fields

| Field | Type | Description |
|-------|------|-------------|
| Camunda Connection | Connection | The Camunda Connection described above. |
| Webhook ID | CognigyText | The **Webhook ID** of the start event in Camunda: the last part of the webhook URL, after `/inbound/`. Copy it exactly, it is case-sensitive. It is appended to the `baseUrl` of the Connection. Leading and trailing whitespace is removed. A value with a `/` or an invisible character in it, `.` and `..` are rejected. Enter a fixed value and don't use CognigyScript with text from the user: the Connection and its API key are shared by all webhooks that accept this API key, so such a value would let the user choose which of them is started. |
| Text | CognigyText | Sent as the `text` property of the payload. Default: `{{input.text}}`, the last message of the user. It can be any text or CognigyScript, for example a summary of the conversation. |
| Data | JSON | Sent as the `data` property of the payload. This is the place for all business information the process needs, such as customer, claim or order details. CognigyScript such as `{{input.userId}}` or `{{context.customerName}}` can be used in string values. CognigyScript is inserted as plain text without JSON escaping, so a value that contains a double quote or a line break makes the JSON invalid and the Node continues with the **Failed** child. Put free text such as `{{input.text}}` into the **Text** field instead. The field is pre-filled with an example of an insurance claim that can be adjusted or replaced. |
| Storage Option | Section | Whether the result is stored in the Input or the Context object, and under which key. Default: `input.camunda` |

The request to Camunda is sent with a timeout of 19 seconds, just below the 20 seconds that Cognigy allows an Extension Node by default. If Camunda sends no answer at all within that time, the Flow continues with the **Failed** child. The timeout restarts whenever data arrives, so an answer that starts but then trickles or stalls can take longer than Cognigy's limit, and Cognigy then stops the Node and neither child runs. A request that timed out has an unknown outcome: Camunda may still have started the process.

### Payload

The `sessionId`, `userId` and `URLToken` are taken from the current Input object automatically, while `text` and `data` come from the Node fields:

```json
{
  "sessionId": "{{input.sessionId}}",
  "text": "<Text field>",
  "userId": "{{input.userId}}",
  "data": {
    "event": "claim_initiated",
    "customer": { "id": "CUST-12345", "phone": "{{input.userId}}" },
    "claim": { "type": "property_damage", "estimated_loss": 15000 },
    "conversation": { "session_id": "{{input.sessionId}}" }
  },
  "URLToken": "{{input.URLToken}}"
}
```

| Property | Source | Purpose in Camunda |
|----------|--------|--------------------|
| sessionId | `input.sessionId` | Identifies the conversation, e.g. for messages back into the conversation |
| text | Text field | Free text, e.g. the user's request or a summary |
| userId | `input.userId` | Identifies the user, e.g. the phone number in a voice conversation |
| data | Data field | The business data the process works with |
| URLToken | `input.URLToken` | Identifies the Cognigy.AI Endpoint, e.g. for the Inject or Notify API |

Inside the webhook connector, these properties are available as `request.body`, for example `request.body.data.claim.estimated_loss`. The process itself only sees what the **Result variable** or the **Result expression** of the start event (section *Output mapping*) turns into process variables. To hand over the conversation and the business data, use for example this **Result expression**:

```
={sessionId: request.body.sessionId, userId: request.body.userId, URLToken: request.body.URLToken, text: request.body.text, data: request.body.data}
```

The process can then work with `sessionId` and `data.claim.estimated_loss`. From Camunda 8.9 on, the **Result expression** is pre-filled, so that the whole body becomes the single process variable `myRequestBody`, for example `myRequestBody.data.claim.estimated_loss`. In earlier versions, no process variables are created until you fill in a **Result variable** or a **Result expression**.

### Child Nodes

The Flow continues with one of two child Nodes, depending on the result of the API call:

| Child Node | Description |
|------------|-------------|
| Process Started | The connector responded with a 2xx status code. In the default *Asynchronous* **Response mode**, this means that Camunda created the process instance, not that the process has finished. If the webhook has an **Activation condition** and **Consume unmatched events** (Camunda 8.6 and later) is checked (the default), a request that doesn't match is also answered with `200`, and no process is started. |
| Failed | The request failed, e.g. because of a non-2xx status code (`401` for a missing or invalid API key, `404` for an unknown or undeployed **Webhook ID**, `405` if the **Webhook method** of the webhook doesn't accept `POST`, a `3xx` status for a redirect, which the Node doesn't follow), a response larger than 5 MiB, a timeout or a network error. The Flow also continues here, without a request being sent, if the `baseUrl`, the `apiKey` or the **Webhook ID** is missing or invalid, or if the JSON in **Data** is invalid. |

This allows the AI Agent to react accordingly, for example by confirming the claim to the customer or by offering a handover to a human agent if the process could not be started (after a timeout, the outcome is unknown).

### Result

#### Success

On success, the HTTP status and the response body of the connector are stored. By default, the connector answers `200` with an empty body:

```json
{
  "status": 200,
  "data": ""
}
```

##### Return the process instance key

The response body is empty unless the webhook has a **Response expression** (Camunda 8.6 or later; section *Webhook response*). Set it on the start event to return the key of the new process instance, so that the AI Agent can give the customer a reference and later steps can use it:

```
={"body": {"processInstanceKey": string(correlation.processInstanceKey)}}
```

The result is then stored like this, so the key is available as `input.camunda.data.processInstanceKey` (or `context.camunda.data.processInstanceKey`, depending on the **Storage Option**):

```json
{
  "status": 200,
  "data": { "processInstanceKey": "2251799813774245" }
}
```

Return the key as a **string**. Process instance keys are 64-bit integers that can exceed JavaScript's `Number.MAX_SAFE_INTEGER` on clusters with more partitions, and such a number would silently be corrupted when the response is parsed. In *Asynchronous* mode, the **Response expression** of a plain start event can use the request and the `correlation` object, which holds only `processInstanceKey` and `tenantId`, so values that the process computes later, such as a claim ID, can't be returned. See [Response expression](https://docs.camunda.io/docs/components/connectors/protocol/http-webhook/#response-expression) and [the `correlation` object](https://docs.camunda.io/docs/components/connectors/protocol/http-webhook/#use-the-correlation-object) in the Camunda documentation.

#### Failure

If the request fails, the error message, HTTP status and response body (if available) are stored instead, and the error is written to the Project logs:

```json
{
  "error": "Request failed with status code 404",
  "status": 404,
  "data": ""
}
```

The `404` of an unknown **Webhook ID** has no response body, so `data` is an empty string. For the `401` of the API key check, `data` is an empty string or an object with a `reason`, depending on the Camunda version, so recognize it by `status` and not by `data`. Other errors can carry a JSON body as well, for example `{ "reason": "Method POST not supported" }` if the **Webhook method** of the webhook doesn't accept `POST`. After a timeout or a network error, there is normally no HTTP status and no response body.

If the `baseUrl` of the Connection, its `apiKey` or the **Webhook ID** is missing or invalid, for example because the `baseUrl` doesn't start with `https://` or `http://`, no request is sent. The error message names the invalid field, but doesn't repeat its value.
