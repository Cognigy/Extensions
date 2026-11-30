# Camunda

Starts a [Camunda](https://camunda.com/) 8 SaaS process from a Cognigy.AI conversation. Camunda is the process orchestration platform based on BPMN.

With this Extension, an AI Agent can hand over the outcome of a conversation to a business process in Camunda 8 SaaS. A typical example is an insurance claim: the AI Agent collects the details of the damage from the customer, and the **Start Process** Node passes these details to Camunda, where a BPMN process takes over the further handling of the claim, such as assigning an adjuster, checking the policy or sending confirmations.

The Extension is built for one thing: the **Start Process** Node starts a Camunda process through the HTTP Webhook connector of a Camunda 8 SaaS cluster. It has no Node for reading the status of a process and none that is designed to send messages to a process that is already running. Camunda 8 Self-Managed isn't supported.

## How it works

Camunda 8 can start processes from external systems through an [HTTP Webhook inbound connector](https://docs.camunda.io/docs/components/connectors/protocol/http-webhook/). When a BPMN process contains a start event that uses the **Webhook Start Event Connector**, Camunda activates a unique URL for it when the process is deployed (it can take a few seconds until the connector runtime has picked up a new deployment, and until then the URL answers `404`). Every request that passes the authorization of the webhook and its optional **Activation condition** starts a new process instance. Inside the connector, the request is available as `request.body`, `request.headers` and `request.params`. It only becomes process variables through the **Result variable** or the **Result expression** of the start event (section *Output mapping*).

This Extension calls exactly such a webhook:

1. The Flow reaches the **Start Process** Node.
2. The Node builds the webhook URL from the values stored in the Camunda Connection.
3. The Node builds the JSON payload from the current conversation (`sessionId`, `userId`, `URLToken`), the configured **Text** and the configured **Data**. CognigyScript in these fields, such as `{{input.text}}` or `{{context.claim.amount}}`, is resolved before the request is sent.
4. The Node sends the payload as an HTTP `POST` request with an `Authorization: Bearer <token>` header to Camunda.
5. Camunda checks the API key, starts the process instance and answers immediately (with the default *Asynchronous* **Response mode**, see the prerequisites below).
6. The Node stores the response (or the error) in the Input or Context object and continues the Flow with the **Process Started** or the **Failed** child Node.

```
Cognigy.AI Flow                                  Camunda 8 SaaS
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

1. A Camunda 8 SaaS cluster.
2. A deployed BPMN process with a start event of the type **Webhook Start Event Connector**.
3. API key authorization on the webhook, see [API key authorization](https://docs.camunda.io/docs/components/connectors/protocol/http-webhook/#how-to-configure-api-key-authorization) in the Camunda documentation. In the section **Authorization** of the start event, set **Authorization type** to *API key* and configure:
   - **API key:** `{{secrets.COGNIGY_WEBHOOK_KEY}}`. Store the key as a [cluster secret](https://docs.camunda.io/docs/components/saas/clusters/manage-secrets/) in Camunda rather than typing it into the field (the tab is called **Connector secrets** before Camunda 8.10). `COGNIGY_WEBHOOK_KEY` is only an example name; from Camunda 8.10 on, you can also write `=camunda.secrets.COGNIGY_WEBHOOK_KEY`. Enter the same key as `bearerToken` in the Cognigy Connection.
   - **API key locator:** `=split(request.headers.authorization, " ")[2]`. This is the default of the connector. It reads the key from the `Authorization: Bearer <key>` header that the Extension sends.
   - Don't use another authorization type, in particular not JWT: the Connection stores one static token that is never refreshed, so a JWT from an identity provider stops working when it expires, and every call then fails with `401`. Leave **HMAC authentication** (section **Authentication**) disabled as well: the Extension doesn't sign its requests, so every call would fail with `401`.
4. **Response mode** of the webhook (Camunda 8.9 and later; earlier versions always answer asynchronously): keep the default *Asynchronous*. In *Synchronous* mode, the call only returns when the whole process instance has finished. A process that runs longer than Camunda's own request timeout or the 19-second timeout of the Extension ends in the **Failed** child although it was started, and a process that waits for a user task, a message or a longer timer can't finish in time. See [Response mode](https://docs.camunda.io/docs/components/connectors/protocol/http-webhook/#response-mode) in the Camunda documentation.
5. The webhook URL. Once the process is deployed, select the start event and open the **Webhooks** tab of the properties panel (in Web Modeler, or in Camunda Hub since Camunda 8.10). It lists the URL for every cluster the process is deployed to.

## Connection

The Connection stores the API key and splits the webhook URL into its parts, so that one Extension can be used for different clusters and webhooks by simply creating another Connection. The webhook URL of a Camunda 8 SaaS inbound connector has the following shape:

```
https://<region>.connectors.camunda.io/<clusterId>/inbound/<inboundId>
```

For example, the URL `https://bru-2.connectors.camunda.io/11111111-2222-3333-4444-555555555555/inbound/my-webhook-id` is split up into:

| Field | Description | Example |
|-------|-------------|---------|
| bearerToken | The API key. It is sent in the `Authorization: Bearer <token>` header and must be the same key that is configured as **API key** on the webhook (the value of the secret, if you stored it as a cluster secret). | `my-secret-api-key` |
| region | The region of the Camunda cluster (the subdomain before `.connectors.camunda.io`). It must be a single host name label: 1 to 63 letters, digits or hyphens, not starting or ending with a hyphen (upper case is converted to lower case). | `bru-2` |
| clusterId | The ID of the Camunda cluster (the path segment before `/inbound`). Only letters, digits, hyphens and underscores are allowed. | `11111111-2222-3333-4444-555555555555` |
| inboundId | The **Webhook ID** that is configured on the start event in Camunda (the path segment after `/inbound`). Only letters, digits, hyphens and underscores are allowed. | `my-webhook-id` |

The Node checks these values before it sends anything. If one of them is not valid, no request is sent and the Flow continues with the **Failed** child. This way, the Extension always builds a URL on a `connectors.camunda.io` host.

## Node: Start Process

Sends a `POST` request with a JSON payload to the configured inbound webhook connector and thereby starts a Camunda process.

### Fields

| Field | Type | Description |
|-------|------|-------------|
| Camunda Connection | Connection | The Camunda Connection described above. |
| Text | CognigyText | Sent as the `text` property of the payload. Default: `{{input.text}}`, the last message of the user. It can be any text or CognigyScript, for example a summary of the conversation. |
| Data | JSON | Sent as the `data` property of the payload. This is the place for all business information the process needs, such as customer, claim or order details. CognigyScript such as `{{input.userId}}` or `{{context.customerName}}` can be used in string values. CognigyScript is inserted as plain text without JSON escaping, so a value that contains a double quote or a line break makes the JSON invalid and the Node continues with the **Failed** child. Put free text such as `{{input.text}}` into the **Text** field instead. The field is pre-filled with an example of an insurance claim that can be adjusted or replaced. |
| Storage Option | Select | Whether the result is stored in the Input or the Context object, and under which key. Default: `input.camunda` |

The request to Camunda is sent with a timeout of 19 seconds, just below the 20 seconds that Cognigy allows an Extension Node by default. If Camunda doesn't answer in time, the Flow continues with the **Failed** child. A request that timed out has an unknown outcome: Camunda may still have started the process.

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
| Process Started | The connector responded with a 2xx status code. In the default *Asynchronous* **Response mode**, this means that Camunda created the process instance, not that the process has finished. If the webhook has an **Activation condition** and **Consume unmatched events** is checked (the default), a request that doesn't match is also answered with `200`, and no process is started. |
| Failed | The request failed, e.g. because of a non-2xx status code (`401` for a missing or invalid API key, `404` for an unknown or undeployed **Webhook ID**, `405` if the **Webhook method** of the webhook doesn't accept `POST`), a timeout or a network error. The Flow also continues here, without a request being sent, if a value of the Connection or the JSON in **Data** is invalid. |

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

If the request fails, the error message, HTTP status and response body (if available) are stored instead, and the error is written to the Flow log:

```json
{
  "error": "Request failed with status code 401",
  "status": 401,
  "data": ""
}
```

For the `401` of the API key check and the `404` of an unknown **Webhook ID**, Camunda sends no response body, so `data` is an empty string. Other errors can carry a JSON body, for example `{ "reason": "Method POST not supported" }` if the **Webhook method** of the webhook doesn't accept `POST`. After a timeout or a network error, there is normally no HTTP status and no response body.
