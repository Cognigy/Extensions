import { createKnowledgeConnector } from "@cognigy/extension-tools";
import { authenticate } from "../authenticate";
import {
    articleBody,
    buildArticleText,
    chunkArticleMarkdown,
    chunkMetadata,
    chunkTextBudget,
    cleanFieldList,
    cleanTags,
    contentHash,
    isValidLanguageCode,
    isValidSfApiName,
    MAX_CHUNKS_PER_SOURCE,
    mergeTags,
    sanitizeSourceName,
    sanitizeText,
    slugTag,
    toSoqlDateTime
} from "./helper/articleText";
import {
    autoContentFields,
    canonicalFields,
    chooseKnowledgeObject,
    describeContentFields,
    ISObjectField,
    ISObjectSummary,
    knowledgeObjects,
    describeRecordType,
    missingFields,
    recordTypeCondition
} from "./helper/salesforceSchema";

interface IOAuthConnection {
    consumerKey: string;
    consumerSecret: string;
    instanceUrl: string;
}

type Role = "agent" | "supervisor";

/**
 * Cognigy stops Knowledge Connector runs after 15 minutes. Stopping earlier
 * leaves time to finish the current article, so the run ends cleanly and the
 * next sync continues where this one stopped (unchanged articles are skipped).
 */
const MAX_RUN_MINUTES = 12;
/** Fail the run when more than this share of articles could not be imported. */
const MAX_ERROR_RATIO = 0.5;

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
    const n = typeof value === "number" ? value : Number(value);
    if (value === undefined || value === null || value === "" || !Number.isFinite(n)) return fallback;
    return Math.min(Math.max(Math.round(n), min), max);
}

function errorMessage(error: unknown): string {
    const err = error as { response?: { data?: unknown }; message?: string };
    if (err?.response?.data) {
        const data = err.response.data;
        return typeof data === "string" ? data : JSON.stringify(data);
    }
    return err?.message ?? String(error);
}

function alternateKnowledgeApiName(apiName: string): string | undefined {
    if (apiName === "Knowledge_Article__kav") return "Knowledge__kav";
    if (apiName === "Knowledge__kav") return "Knowledge_Article__kav";
    return undefined;
}

export const salesforceKnowledgeConnector = createKnowledgeConnector({
    type: "salesforceKnowledgeConnector",
    label: "Salesforce Knowledge",
    summary: "Imports published Salesforce Knowledge articles into Cognigy Knowledge AI with role-based separation for supervisors and managers. Only new, changed and removed articles are updated on each sync.",
    fields: [
        {
            key: "oauthConnection",
            label: "Salesforce Connected App",
            type: "connection",
            params: { connectionType: "oauth", required: true }
        },
        {
            key: "knowledgeApiName",
            label: "Knowledge Object",
            type: "select",
            defaultValue: "auto",
            description: "Loads from Salesforce once the connection is chosen. \"Not connected\" shows the reason. Auto-detect uses the standard Knowledge object, or the only one found.",
            params: {
                required: true,
                options: [{ label: "Auto-detect", value: "auto" }]
            },
            optionsResolver: {
                dependencies: ["oauthConnection"] as string[],
                // Cognigy runs resolver functions in isolation: everything they use
                // must be defined inside the function (no imports or outer constants).
                resolverFunction: async ({ api, config }) => {
                    const fail = (reason: string) => [{ label: `Not connected: ${reason}`.slice(0, 150), value: "auto" }];
                    const conn = config.oauthConnection;
                    if (!conn?.consumerKey || !conn?.consumerSecret || !conn?.instanceUrl) return fail("choose a Salesforce Connected App connection");
                    let raw = String(conn.instanceUrl).trim();
                    if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
                    let host = "";
                    try { host = new URL(raw).hostname.toLowerCase(); } catch { return fail(`Instance URL "${conn.instanceUrl}" is not a URL`); }
                    if (/(^|\.)(cognigy\.(ai|cloud|com)|nicecxone\.com|niceincontact\.com)$/.test(host)) return fail("Instance URL is a Cognigy address. Use https://<domain>.my.salesforce.com");
                    host = host.replace(/\.my\.salesforce-setup\.com$/, ".my.salesforce.com")
                        .replace(/\.sandbox\.lightning\.force\.com$/, ".sandbox.my.salesforce.com")
                        .replace(/\.develop\.lightning\.force\.com$/, ".develop.my.salesforce.com")
                        .replace(/\.lightning\.force\.com$/, ".my.salesforce.com");
                    const base = `https://${host}`;
                    let token: string | undefined;
                    try {
                        const auth: any = await api.httpRequest({
                            method: "POST",
                            url: `${base}/services/oauth2/token`,
                            headers: { "Content-Type": "application/x-www-form-urlencoded" },
                            // @ts-ignore
                            data: `grant_type=client_credentials&client_id=${encodeURIComponent(conn.consumerKey)}&client_secret=${encodeURIComponent(conn.consumerSecret)}`
                        });
                        token = auth?.data?.access_token;
                        if (!token) return fail(`HTTP ${auth?.status ?? "?"} ${auth?.data?.error ?? ""} ${auth?.data?.error_description ?? ""}`.trim());
                    } catch (error: any) {
                        const d = error?.response?.data;
                        return fail(`${d?.error ?? error?.message ?? "token request failed"} ${d?.error_description ?? ""} at ${base}`.trim());
                    }
                    const res: any = await api.httpRequest({
                        method: "GET",
                        url: `${base}/services/data/v62.0/sobjects`,
                        headers: { Authorization: `Bearer ${token}` }
                    });
                    const objects = (res?.data?.sobjects ?? [])
                        .filter((o: any) => /__kav$/i.test(o?.name ?? "") && o.queryable !== false)
                        .map((o: any) => ({ label: `${o.label} (${o.name})`, value: o.name }));
                    if (objects.length === 0) return fail("connected, but no Knowledge object (*__kav) is readable by the Run As user");
                    return [{ label: `Auto-detect (connected to ${host})`, value: "auto" }, ...objects];
                }
            }
        },
        {
            key: "recordType",
            label: "Article Record Type",
            type: "select",
            defaultValue: "all",
            description: "Import only articles of one record type, e.g. Support KB. Loads from the Knowledge Object once the connection is chosen. Default: all record types.",
            params: {
                required: false,
                options: [{ label: "All record types", value: "all" }]
            },
            optionsResolver: {
                dependencies: ["oauthConnection", "knowledgeApiName"] as string[],
                // Self-contained for the same reason as the Knowledge Object resolver
                resolverFunction: async ({ api, config }) => {
                    const all = { label: "All record types", value: "all" };
                    const conn = config.oauthConnection;
                    const objectName = String(config.knowledgeApiName ?? "");
                    if (!conn?.consumerKey || !conn?.consumerSecret || !conn?.instanceUrl) return [all];
                    let raw = String(conn.instanceUrl).trim();
                    if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
                    let host = "";
                    try { host = new URL(raw).hostname.toLowerCase(); } catch { return [all]; }
                    host = host.replace(/\.my\.salesforce-setup\.com$/, ".my.salesforce.com")
                        .replace(/\.sandbox\.lightning\.force\.com$/, ".sandbox.my.salesforce.com")
                        .replace(/\.develop\.lightning\.force\.com$/, ".develop.my.salesforce.com")
                        .replace(/\.lightning\.force\.com$/, ".my.salesforce.com");
                    const base = `https://${host}`;
                    try {
                        const auth: any = await api.httpRequest({
                            method: "POST",
                            url: `${base}/services/oauth2/token`,
                            headers: { "Content-Type": "application/x-www-form-urlencoded" },
                            // @ts-ignore
                            data: `grant_type=client_credentials&client_id=${encodeURIComponent(conn.consumerKey)}&client_secret=${encodeURIComponent(conn.consumerSecret)}`
                        });
                        const token = auth?.data?.access_token;
                        if (!token) return [all];
                        let name = objectName;
                        if (!/__kav$/i.test(name)) {
                            const list: any = await api.httpRequest({ method: "GET", url: `${base}/services/data/v62.0/sobjects`, headers: { Authorization: `Bearer ${token}` } });
                            const kav = (list?.data?.sobjects ?? []).filter((o: any) => /__kav$/i.test(o?.name ?? ""));
                            const std = kav.find((o: any) => /^knowledge(_article)?__kav$/i.test(o.name));
                            name = (std ?? (kav.length === 1 ? kav[0] : undefined))?.name ?? "";
                            if (!name) return [all];
                        }
                        const res: any = await api.httpRequest({ method: "GET", url: `${base}/services/data/v62.0/sobjects/${encodeURIComponent(name)}/describe`, headers: { Authorization: `Bearer ${token}` } });
                        const types = (res?.data?.recordTypeInfos ?? [])
                            .filter((r: any) => r?.developerName && r.developerName !== "Master" && r.active !== false && r.available !== false)
                            .map((r: any) => ({ label: `${r.name} (${r.developerName})`.slice(0, 150), value: r.developerName }));
                        // Articles saved without a record type show up as "Master"
                        const none = types.length > 0 ? [{ label: "No record type (Master)", value: "master" }] : [];
                        return [all, ...types, ...none];
                    } catch {
                        return [all];
                    }
                }
            }
        },
        {
            key: "language",
            label: "Language",
            type: "text",
            defaultValue: "en_US",
            description: "Language code to filter published articles, e.g. en_US",
            params: { required: true }
        },
        {
            key: "summaryField",
            label: "Summary Field",
            type: "select",
            defaultValue: "none",
            description: "Optional. Imported first as its own chunk. Not required: Knowledge AI searches all imported text by meaning, but a summary in customer words can improve matching.",
            params: { options: [{ label: "None", value: "none" }, { label: "Summary", value: "Summary" }] },
            optionsResolver: {
                dependencies: ["oauthConnection", "knowledgeApiName"] as string[],
                // Self-contained for the same reason as the Knowledge Object resolver
                resolverFunction: async ({ api, config }) => {
                    const none = { label: "None", value: "none" };
                    const conn = config.oauthConnection;
                    const objectName = String(config.knowledgeApiName ?? "");
                    if (!conn?.consumerKey || !conn?.consumerSecret || !conn?.instanceUrl) return [none];
                    let raw = String(conn.instanceUrl).trim();
                    if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
                    let host = "";
                    try { host = new URL(raw).hostname.toLowerCase(); } catch { return [none]; }
                    host = host.replace(/\.my\.salesforce-setup\.com$/, ".my.salesforce.com")
                        .replace(/\.sandbox\.lightning\.force\.com$/, ".sandbox.my.salesforce.com")
                        .replace(/\.develop\.lightning\.force\.com$/, ".develop.my.salesforce.com")
                        .replace(/\.lightning\.force\.com$/, ".my.salesforce.com");
                    const base = `https://${host}`;
                    try {
                        const auth: any = await api.httpRequest({
                            method: "POST",
                            url: `${base}/services/oauth2/token`,
                            headers: { "Content-Type": "application/x-www-form-urlencoded" },
                            // @ts-ignore
                            data: `grant_type=client_credentials&client_id=${encodeURIComponent(conn.consumerKey)}&client_secret=${encodeURIComponent(conn.consumerSecret)}`
                        });
                        const token = auth?.data?.access_token;
                        if (!token) return [none];
                        let name = objectName;
                        if (!/__kav$/i.test(name)) {
                            const list: any = await api.httpRequest({ method: "GET", url: `${base}/services/data/v62.0/sobjects`, headers: { Authorization: `Bearer ${token}` } });
                            const kav = (list?.data?.sobjects ?? []).filter((o: any) => /__kav$/i.test(o?.name ?? ""));
                            const std = kav.find((o: any) => /^knowledge(_article)?__kav$/i.test(o.name));
                            name = (std ?? (kav.length === 1 ? kav[0] : undefined))?.name ?? "";
                            if (!name) return [none];
                        }
                        const res: any = await api.httpRequest({ method: "GET", url: `${base}/services/data/v62.0/sobjects/${encodeURIComponent(name)}/describe`, headers: { Authorization: `Bearer ${token}` } });
                        const fields = (res?.data?.fields ?? [])
                            .filter((f: any) => f.type === "textarea" || (f.type === "string" && /summary/i.test(f.name)))
                            .map((f: any) => ({ label: `${f.label} (${f.name})`, value: f.name }));
                        return [none, ...fields];
                    } catch {
                        return [none];
                    }
                }
            }
        },
        {
            key: "contentField",
            label: "Content Field",
            type: "select",
            defaultValue: "auto",
            description: "The article body. Auto-detect imports every custom long text and rich text field. Use Additional Content Fields below when the content is split across several fields.",
            params: { options: [{ label: "Auto-detect (all long and rich text fields)", value: "auto" }] },
            optionsResolver: {
                dependencies: ["oauthConnection", "knowledgeApiName"] as string[],
                // Self-contained for the same reason as the Knowledge Object resolver
                resolverFunction: async ({ api, config }) => {
                    const auto = { label: "Auto-detect (all long and rich text fields)", value: "auto" };
                    const conn = config.oauthConnection;
                    const objectName = String(config.knowledgeApiName ?? "");
                    if (!conn?.consumerKey || !conn?.consumerSecret || !conn?.instanceUrl) return [auto];
                    let raw = String(conn.instanceUrl).trim();
                    if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
                    let host = "";
                    try { host = new URL(raw).hostname.toLowerCase(); } catch { return [auto]; }
                    host = host.replace(/\.my\.salesforce-setup\.com$/, ".my.salesforce.com")
                        .replace(/\.sandbox\.lightning\.force\.com$/, ".sandbox.my.salesforce.com")
                        .replace(/\.develop\.lightning\.force\.com$/, ".develop.my.salesforce.com")
                        .replace(/\.lightning\.force\.com$/, ".my.salesforce.com");
                    const base = `https://${host}`;
                    try {
                        const auth: any = await api.httpRequest({
                            method: "POST",
                            url: `${base}/services/oauth2/token`,
                            headers: { "Content-Type": "application/x-www-form-urlencoded" },
                            // @ts-ignore
                            data: `grant_type=client_credentials&client_id=${encodeURIComponent(conn.consumerKey)}&client_secret=${encodeURIComponent(conn.consumerSecret)}`
                        });
                        const token = auth?.data?.access_token;
                        if (!token) return [auto];
                        let name = objectName;
                        if (!/__kav$/i.test(name)) {
                            const list: any = await api.httpRequest({ method: "GET", url: `${base}/services/data/v62.0/sobjects`, headers: { Authorization: `Bearer ${token}` } });
                            const kav = (list?.data?.sobjects ?? []).filter((o: any) => /__kav$/i.test(o?.name ?? ""));
                            const std = kav.find((o: any) => /^knowledge(_article)?__kav$/i.test(o.name));
                            name = (std ?? (kav.length === 1 ? kav[0] : undefined))?.name ?? "";
                            if (!name) return [auto];
                        }
                        const res: any = await api.httpRequest({ method: "GET", url: `${base}/services/data/v62.0/sobjects/${encodeURIComponent(name)}/describe`, headers: { Authorization: `Bearer ${token}` } });
                        const fields = (res?.data?.fields ?? [])
                            .filter((f: any) => f.type === "textarea" && !/^summary$/i.test(f.name))
                            .map((f: any) => ({ label: `${f.label} (${f.name})`, value: f.name }));
                        return [auto, ...fields];
                    } catch {
                        return [auto];
                    }
                }
            }
        },
        {
            key: "agentFields",
            label: "Additional Content Fields",
            type: "textArray",
            defaultValue: [],
            description: "Optional API names of more fields, imported in order after Summary and Content. If Content Field is Auto-detect and this has entries, only these are imported.",
            params: { required: false }
        },
        {
            key: "agentTags",
            label: "Agent Knowledge Tags",
            type: "chipInput",
            defaultValue: [],
            description: "Optional tags for every agent knowledge source, e.g. agent. None by default. Lowercased automatically; spaces become hyphens. Press ENTER to add a tag."
        },
        {
            key: "salesforceTags",
            label: "Also Tag With Salesforce",
            type: "select",
            defaultValue: "both",
            description: "Adds tags taken from each article in Salesforce (record type and data categories by default), so Knowledge searches can be filtered by them.",
            params: {
                options: [
                    { label: "Nothing (no tags from Salesforce)", value: "none" },
                    { label: "Article record type (e.g. support-kb)", value: "recordType" },
                    { label: "Data categories (e.g. billing)", value: "dataCategories" },
                    { label: "Record type and data categories", value: "both" }
                ]
            }
        },
        {
            key: "supervisorFields",
            label: "Supervisor / Manager Content Fields",
            type: "textArray",
            defaultValue: [],
            description: "Optional manager-only field API names, e.g. Manager_Actions__c, Manager_scripting__c. Creates a separate supervisor-tagged source per article with content in them. Missing fields are skipped.",
            params: { required: false }
        },
        {
            key: "supervisorTags",
            label: "Supervisor Knowledge Tags",
            type: "chipInput",
            defaultValue: ["supervisor"],
            description: "Tags applied to supervisor-only knowledge sources. Lowercased automatically; spaces become hyphens. Press ENTER to add a tag."
        },
        {
            key: "chunkSize",
            label: "Chunk Size (characters)",
            type: "number",
            defaultValue: 1800,
            description: "Maximum characters per Knowledge Chunk (300 to 1900). The chunk metadata is accounted for automatically."
        },
        {
            key: "syncMode",
            label: "Sync Mode",
            type: "select",
            defaultValue: "full",
            description: "Full: fetch all published articles (recommended, unchanged articles are skipped via content hash, and removed articles are deleted). Incremental: only fetch articles modified since Last Sync Date.",
            params: {
                options: [
                    { label: "Full", value: "full" },
                    { label: "Incremental (filter by Last Sync Date)", value: "incremental" }
                ]
            }
        },
        {
            key: "lastSyncDate",
            label: "Last Sync Date",
            type: "text",
            description: "Date for Incremental mode, e.g. 2026-01-01 or 2026-01-01T00:00:00Z. Removed articles are not deleted in Incremental mode.",
            params: { required: false },
            condition: { key: "syncMode", value: "incremental" }
        },
        {
            key: "maxDeletePercent",
            label: "Max Deletions (%)",
            type: "number",
            defaultValue: 25,
            description: "If a sync would delete more than this percentage of sources, it deletes none. Prevents mass deletion after an incomplete Salesforce query."
        },
        {
            key: "maxRunMinutes",
            label: "Max Sync Duration (minutes)",
            type: "number",
            defaultValue: MAX_RUN_MINUTES,
            description: "The sync stops starting new articles after this time (1 to 12; Cognigy stops Knowledge Connector runs after 15 minutes). Remaining articles are imported by the next sync."
        }
    ] as const,
    sections: [
        {
            key: "moreFields",
            label: "Additional Content Fields",
            defaultCollapsed: true,
            fields: ["agentFields"]
        },
        {
            key: "supervisorAccess",
            label: "Supervisor / Manager Access",
            defaultCollapsed: true,
            fields: ["supervisorFields", "supervisorTags"]
        },
        {
            key: "syncSettings",
            label: "Sync Settings",
            defaultCollapsed: true,
            fields: ["chunkSize", "syncMode", "lastSyncDate", "maxDeletePercent", "maxRunMinutes"]
        }
    ],
    form: [
        { type: "field", key: "oauthConnection" },
        { type: "field", key: "knowledgeApiName" },
        { type: "field", key: "recordType" },
        { type: "field", key: "language" },
        { type: "field", key: "summaryField" },
        { type: "field", key: "contentField" },
        { type: "section", key: "moreFields" },
        { type: "field", key: "agentTags" },
        { type: "field", key: "salesforceTags" },
        { type: "section", key: "supervisorAccess" },
        { type: "section", key: "syncSettings" }
    ],
    function: async ({ config, api, sources }) => {
        const startedAt = Date.now();
        const deadline = startedAt + clampNumber(config.maxRunMinutes, MAX_RUN_MINUTES, 1, MAX_RUN_MINUTES) * 60_000;
        const chunkSize = clampNumber(config.chunkSize, 1800, 300, 1900);
        const maxDeletePercent = clampNumber(config.maxDeletePercent, 25, 0, 100);
        const incremental = (config.syncMode as string) === "incremental";

        // --- Input validation (prevents SOQL injection) ----------------------
        const configuredObject = ((config.knowledgeApiName as string) ?? "").trim() || "auto";
        if (configuredObject.toLowerCase() !== "auto" && !isValidSfApiName(configuredObject)) {
            throw new Error(`[Salesforce KC] Invalid Knowledge Object API name: "${configuredObject}". Must match [A-Za-z_][A-Za-z0-9_]*.`);
        }
        const language = ((config.language as string) ?? "").trim();
        if (!isValidLanguageCode(language)) {
            throw new Error(`[Salesforce KC] Invalid Language code: "${language}". Expected format e.g. en_US or de.`);
        }

        const pick = (value: unknown, unset: string): string[] => {
            const v = String(value ?? "").trim();
            return v && v.toLowerCase() !== unset ? [v] : [];
        };
        const summaryFields = pick(config.summaryField, "none");
        const contentFields = pick(config.contentField, "auto");
        const extraFields = cleanFieldList(config.agentFields);
        let supervisorFields = cleanFieldList(config.supervisorFields);
        const invalidFields = [...summaryFields, ...contentFields, ...extraFields, ...supervisorFields].filter((f: string) => !isValidSfApiName(f));
        if (invalidFields.length > 0) {
            throw new Error(`[Salesforce KC] Invalid field API name(s): ${invalidFields.join(", ")}.`);
        }
        const tagsByRole: Record<Role, string[]> = {
            agent: cleanTags(config.agentTags),
            supervisor: cleanTags(config.supervisorTags)
        };

        const rawDate = ((config.lastSyncDate as string) ?? "").trim();
        const sinceDate = incremental && rawDate ? toSoqlDateTime(rawDate) : null;
        if (incremental && rawDate && !sinceDate) {
            throw new Error(`[Salesforce KC] Invalid Last Sync Date: "${rawDate}". Expected e.g. 2026-01-01 or 2026-01-01T00:00:00Z`);
        }

        // --- Query published articles ---------------------------------------
        const salesforceConnection = await authenticate(config.oauthConnection as IOAuthConnection);
        const apiPath = `/services/data/v${salesforceConnection.apiVersion}`;

        // --- Resolve the object and fields from Salesforce's own schema ------
        // Field names typed by hand (or defaults copied from another org) were the
        // main cause of failed syncs, so check them against describe first.
        let apiName: string;
        let objectFields: ISObjectField[];
        let recordTypeInfos: any[];
        try {
            const global = await salesforceConnection.request({ method: "GET", url: `${apiPath}/sobjects` });
            const sobjects: ISObjectSummary[] = global?.data?.sobjects ?? [];
            try {
                apiName = chooseKnowledgeObject(configuredObject, sobjects);
            } catch (error) {
                const alternate = alternateKnowledgeApiName(configuredObject);
                const found = alternate && knowledgeObjects(sobjects).find((o) => o.name === alternate);
                if (!found) throw error;
                console.warn(`[Salesforce KC] Knowledge object "${configuredObject}" is unavailable; using "${alternate}".`);
                apiName = alternate as string;
            }
            const described = await salesforceConnection.request({ method: "GET", url: `${apiPath}/sobjects/${encodeURIComponent(apiName)}/describe` });
            objectFields = described?.data?.fields ?? [];
            recordTypeInfos = described?.data?.recordTypeInfos ?? [];
        } catch (error) {
            throw new Error(`[Salesforce KC] Could not read the Knowledge object, existing knowledge was kept: ${errorMessage(error)}`);
        }

        const dropMissing = (label: string, wanted: string[]): string[] => {
            const missing = missingFields(objectFields, wanted);
            if (missing.length > 0) {
                console.warn(`[Salesforce KC] ${label} not on ${apiName}, skipped: ${missing.join(", ")}. Text fields on ${apiName}: ${describeContentFields(objectFields)}`);
            }
            // Use the object's own spelling, so the values are found on the returned records
            return canonicalFields(objectFields, wanted.filter((f) => !missing.includes(f)));
        };
        supervisorFields = dropMissing("Supervisor field(s)", supervisorFields);
        const chosen = dropMissing("Content field(s)", [...summaryFields, ...contentFields, ...extraFields]);
        // A manager-only field must never reach agent sources, so a field in both lists stops the sync
        const managerOnly = new Set(supervisorFields);
        const overlap = chosen.filter((f) => managerOnly.has(f));
        if (overlap.length > 0) {
            throw new Error(`[Salesforce KC] ${overlap.join(", ")} is selected for agent content (Summary, Content or Additional Content Fields) and is also a Supervisor / Manager field. Remove it from one of them; existing knowledge was kept.`);
        }
        const autoDetect = contentFields.length === 0 && extraFields.length === 0;
        const agentFields = [...new Set(autoDetect
            ? [...chosen, ...autoContentFields(objectFields, [...supervisorFields, ...chosen])]
            : chosen)];
        if (agentFields.length === 0) {
            throw new Error(`[Salesforce KC] No content fields to import from ${apiName}. Choose a Content Field. Text fields on ${apiName}: ${describeContentFields(objectFields)}`);
        }
        console.log(`[Salesforce KC] Object ${apiName}; content fields: ${agentFields.join(", ")}${supervisorFields.length ? `; supervisor fields: ${supervisorFields.join(", ")}` : ""}`);

        // Only rich text fields are converted from HTML; plain long text is kept as written
        const richTextFields = new Set(objectFields
            .filter((f) => f.extraTypeInfo === "richtextarea" || f.type === "html")
            .map((f) => f.name));

        const fixedFields = ["Id", "KnowledgeArticleId", "ArticleNumber", "Title", "UrlName", "Language", "LastPublishedDate"];
        const tagMode = String(config.salesforceTags ?? "none");
        const tagByRecordType = (tagMode === "recordType" || tagMode === "both") && missingFields(objectFields, ["RecordTypeId"]).length === 0;
        const tagByCategory = tagMode === "dataCategories" || tagMode === "both";
        const selectFields = [...new Set([...fixedFields, ...(tagByRecordType ? ["RecordTypeId"] : []), ...agentFields, ...supervisorFields])];

        // Optional Article Record Type filter, resolved from describe (never raw user text)
        const recordTypeFilter = recordTypeCondition(String(config.recordType ?? "all"), recordTypeInfos, apiName);
        console.log(`[Salesforce KC] Importing ${describeRecordType(String(config.recordType ?? "all"), recordTypeInfos)}`);

        const buildSoql = (objectName: string) => [
            `SELECT ${selectFields.join(", ")}`,
            `FROM ${objectName}`,
            `WHERE PublishStatus = 'Online'`,
            `AND Language = '${language}'`,
            `AND IsLatestVersion = true`,
            recordTypeFilter ? `AND ${recordTypeFilter}` : "",
            sinceDate ? `AND LastModifiedDate > ${sinceDate}` : "",
            `ORDER BY ArticleNumber ASC`
        ].filter(Boolean).join(" ");

        if (sinceDate) {
            console.log(`[Salesforce KC] Incremental mode: articles modified after ${sinceDate}`);
        }

        let articles: any[];
        try {
            const result = await salesforceConnection.query(buildSoql(apiName), { autoFetch: true });
            articles = result.records ?? [];
        } catch (error) {
            throw new Error(`[Salesforce KC] Salesforce query failed, existing knowledge was kept: ${errorMessage(error)}`);
        }
        console.log(`[Salesforce KC] ${articles.length} article(s) to process`);

        // --- Optional tags taken from Salesforce -------------------------------
        const recordTypeTag = new Map<string, string>();
        if (tagByRecordType) {
            for (const r of recordTypeInfos) {
                if (r?.recordTypeId && r.developerName !== "Master") recordTypeTag.set(r.recordTypeId, slugTag(r.name || r.developerName));
            }
        }
        const categoryTags = new Map<string, string[]>();
        if (tagByCategory) {
            // Lightning Knowledge keeps categories in <Object>__DataCategorySelection, ParentId = the article version
            const selectionObject = apiName.replace(/__kav$/i, "__DataCategorySelection");
            try {
                const selections = await salesforceConnection.query(`SELECT ParentId, DataCategoryName FROM ${selectionObject}`, { autoFetch: true });
                for (const row of selections.records ?? []) {
                    const tag = /^all$/i.test(row.DataCategoryName) ? "" : slugTag(row.DataCategoryName);
                    if (!tag) continue;
                    categoryTags.set(row.ParentId, [...(categoryTags.get(row.ParentId) ?? []), tag]);
                }
            } catch (error) {
                console.warn(`[Salesforce KC] Data categories could not be read from ${selectionObject}, continuing without them: ${errorMessage(error)}`);
            }
        }
        const salesforceTagsFor = (article: any): string[] => mergeTags(
            tagByRecordType && article.RecordTypeId ? [recordTypeTag.get(article.RecordTypeId) ?? ""] : [],
            categoryTags.get(article.Id) ?? []
        );
        if (!incremental && articles.length === 0 && sources.length > 0) {
            throw new Error("[Salesforce KC] Full sync returned no articles while Knowledge Sources exist; existing knowledge was kept. Check the object, language, and Salesforce permissions.");
        }

        // --- Import ------------------------------------------------------------
        const stats = { created: 0, unchanged: 0, chunks: 0, empty: 0, deleted: 0, deletionsSkipped: 0 };
        // externalIdentifiers that are current in Salesforce, used for stale removal
        const alive = new Set<string>();
        // externalIdentifiers that failed this run: keep their previous source
        const failedIds = new Set<string>();
        const failedArticles = new Set<string>();
        let truncated = false;
        let processedArticles = 0;
        // Hashes from the previous sync, to skip unchanged articles locally
        const existingHashes = new Map<string, string>();
        for (const source of sources as any[]) {
            if (source?.externalIdentifier && source?.contentHashOrTimestamp) {
                existingHashes.set(source.externalIdentifier, source.contentHashOrTimestamp);
            }
        }

        const importSource = async (
            role: Role,
            article: any,
            title: string,
            fields: string[]
        ): Promise<void> => {
            const articleNumber = String(article.ArticleNumber || "");
            const externalId = `${articleNumber}:${role}`;
            const text = buildArticleText(title, fields, article, richTextFields);
            const url = `${salesforceConnection.instanceUrl}/lightning/articles/${article.KnowledgeArticleId}`;
            const articleTags = mergeTags(tagsByRole[role], salesforceTagsFor(article));
            if (!articleBody(text)) {
                // An agent source with no content is dropped (and deleted if it existed);
                // a missing supervisor source is the normal case
                if (role === "agent") {
                    stats.empty++;
                    console.log(`[Salesforce KC] No agent content, skipped: ${articleNumber}`);
                }
                return;
            }

            const baseMetadata = chunkMetadata(articleNumber, role, url, "", String(article.Language || ""));
            const chunks = chunkArticleMarkdown(text, chunkTextBudget(chunkSize, baseMetadata));
            if (chunks.length === 0) {
                if (role === "agent") stats.empty++;
                console.log(`[Salesforce KC] Too little ${role} text, skipped: ${articleNumber}`);
                return;
            }

            if (chunks.length > MAX_CHUNKS_PER_SOURCE) {
                // Cognigy allows 1000 chunks per source. Importing part of the article would look
                // complete, so fail it instead (its previous source is kept) and say how to fix it.
                failedIds.add(externalId);
                failedArticles.add(articleNumber);
                console.error(`[Salesforce KC] ${articleNumber} (${role}) needs ${chunks.length} chunks, above Cognigy's limit of ${MAX_CHUNKS_PER_SOURCE} per source. Raise Chunk Size or import fewer fields; its previous source was kept.`);
                return;
            }

            // Tags are part of the hash, so changing any tag setting updates the source
            const hash = contentHash(text, chunkSize, articleTags, [String(article.Language || ""), url]);
            if (existingHashes.get(externalId) === hash) {
                // Unchanged: skip without an API call, so long syncs reach new and changed articles
                alive.add(externalId);
                stats.unchanged++;
                return;
            }

            let knowledgeSourceId: string | undefined;
            try {
                const suffix = role === "supervisor" ? " - Manager" : "";
                const source = await api.upsertKnowledgeSource({
                    name: sanitizeSourceName(`[SF:${articleNumber}] ${title}${suffix}`),
                    description: `Salesforce article ${articleNumber} - ${role}`,
                    tags: articleTags,
                    chunkCount: chunks.length,
                    contentHashOrTimestamp: hash,
                    externalIdentifier: externalId
                });
                alive.add(externalId);

                if (!source) {
                    stats.unchanged++;
                    return;
                }
                knowledgeSourceId = source.knowledgeSourceId;
                for (const chunk of chunks) {
                    await api.createKnowledgeChunk({
                        knowledgeSourceId,
                        text: chunk.text,
                        data: chunkMetadata(articleNumber, role, url, chunk.section, String(article.Language || ""))
                    });
                    stats.chunks++;
                }
                stats.created++;
                console.log(`[Salesforce KC] Imported ${role}: "${title}" (${articleNumber}), ${chunks.length} chunk(s)`);
            } catch (error) {
                alive.delete(externalId);
                failedIds.add(externalId);
                failedArticles.add(articleNumber);
                console.error(`[Salesforce KC] Failed to import ${role} source for ${articleNumber}: ${errorMessage(error)}`);
                if (knowledgeSourceId) {
                    // A half-written source would look up to date on the next run, so remove it
                    try {
                        await api.deleteKnowledgeSource({ knowledgeSourceId });
                    } catch (cleanupError) {
                        console.warn(`[Salesforce KC] Could not remove incomplete source ${knowledgeSourceId}: ${errorMessage(cleanupError)}`);
                    }
                }
            }
        };

        for (const article of articles) {
            if (Date.now() >= deadline) {
                truncated = true;
                console.warn(`[Salesforce KC] Max Sync Duration reached after ${processedArticles} of ${articles.length} article(s). The next sync continues; nothing was deleted.`);
                break;
            }
            processedArticles++;
            const title = sanitizeText(String(article.Title || "")) || `Article ${article.ArticleNumber}`;
            await importSource("agent", article, title, agentFields);
            if (supervisorFields.length > 0) {
                await importSource("supervisor", article, title, supervisorFields);
            }
        }

        // --- Stale source removal ---------------------------------------------
        // Skipped in Incremental mode and after an early stop: without the
        // complete article list, stale sources can't be identified safely.
        const failing = processedArticles > 0 && failedArticles.size / processedArticles > MAX_ERROR_RATIO;
        if (!incremental && !truncated) {
            const toDelete = sources.filter((source: any) => {
                const extId = source.externalIdentifier || source.name;
                return !alive.has(extId) && !failedIds.has(extId);
            });
            const deleteLimit = Math.floor((sources.length * maxDeletePercent) / 100);

            if (failing) {
                stats.deletionsSkipped = toDelete.length;
                console.error(`[Salesforce KC] ${failedArticles.size} of ${processedArticles} article(s) failed, no Knowledge Sources were deleted`);
            } else if (toDelete.length > deleteLimit) {
                stats.deletionsSkipped = toDelete.length;
                console.warn(`[Salesforce KC] ${toDelete.length} Knowledge Source(s) would be deleted, above the safety limit of ${deleteLimit} (${maxDeletePercent}%). Nothing was deleted. Check the Salesforce query, or raise "Max Deletions (%)" if articles really were archived.`);
            } else {
                for (const source of toDelete) {
                    try {
                        await api.deleteKnowledgeSource({ knowledgeSourceId: source.knowledgeSourceId });
                        stats.deleted++;
                        console.log(`[Salesforce KC] Removed stale source: ${source.name}`);
                    } catch (error) {
                        console.warn(`[Salesforce KC] Could not remove stale source ${source.knowledgeSourceId}: ${errorMessage(error)}`);
                    }
                }
            }
        }

        console.log(`[Salesforce KC] Sync finished in ${Math.round((Date.now() - startedAt) / 1000)}s: ${JSON.stringify({ articles: articles.length, processed: processedArticles, truncated, ...stats, failed: failedArticles.size })}`);

        if (failing) {
            throw new Error(`[Salesforce KC] ${failedArticles.size} of ${processedArticles} article(s) could not be imported, so no stale sources were deleted. See the logs for details.`);
        }
    }
});
