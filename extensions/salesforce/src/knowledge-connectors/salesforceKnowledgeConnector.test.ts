import * as assert from "node:assert";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import axios from "axios";
import { salesforceKnowledgeConnector } from "./salesforceKnowledgeConnector";

/**
 * Lifecycle tests for the connector function: Salesforce is mocked at the axios
 * layer (token request + REST calls) and the Knowledge API is a set of mock functions.
 */

const articles = [
    { Id: "ka0V1", KnowledgeArticleId: "kA01", ArticleNumber: "000001", Title: "Reset a password", UrlName: "reset", Language: "en_US", RecordTypeId: "012AA0000000001AAA", KB_Content__c: "<p>Open Settings and choose Reset password.</p>" },
    { Id: "ka0V2", KnowledgeArticleId: "kA02", ArticleNumber: "000002", Title: "Update billing details", UrlName: "billing", Language: "en_US", RecordTypeId: "012AA0000000002AAA", KB_Content__c: "<p>Billing details are changed under Account.</p>" }
];

const describeResult = {
    fields: [
        { name: "Id", type: "id" },
        { name: "Title", type: "string" },
        { name: "RecordTypeId", type: "reference" },
        { name: "Summary", type: "textarea", custom: false },
        { name: "KB_Content__c", label: "Content", type: "textarea", extraTypeInfo: "richtextarea", custom: true }
    ],
    recordTypeInfos: [
        { name: "Support KB", developerName: "Support_KB", recordTypeId: "012AA0000000001AAA", active: true, available: true },
        { name: "Partner KB", developerName: "Partner_KB", recordTypeId: "012AA0000000002AAA", active: true, available: true },
        { name: "Master", developerName: "Master", recordTypeId: "012000000000000AAA", active: true, available: true, master: true }
    ]
};

let soqlQueries: string[] = [];

function mockSalesforce(records: any[] = articles): void {
    mock.method(axios, "post", async () => ({ data: { access_token: "token" } }));
    const http = {
        request: async (config: { url: string }) => {
            if (/\/sobjects$/.test(config.url)) return { data: { sobjects: [{ name: "FAQ__kav", label: "FAQ", queryable: true }] } };
            if (/\/sobjects\/FAQ__kav\/describe$/.test(config.url)) return { data: describeResult };
            throw new Error(`Unexpected request ${config.url}`);
        },
        get: async (_url: string, options?: { params?: { q: string } }) => {
            const soql = options?.params?.q ?? "";
            soqlQueries.push(soql);
            if (/DataCategorySelection/.test(soql)) {
                return { data: { done: true, records: [{ ParentId: "ka0V1", DataCategoryName: "All" }, { ParentId: "ka0V1", DataCategoryName: "Accounts" }] } };
            }
            const filtered = /RecordTypeId = '(\w+)'/.test(soql)
                ? records.filter((r) => r.RecordTypeId === RegExp.$1)
                : records;
            return { data: { done: true, totalSize: filtered.length, records: filtered } };
        }
    };
    mock.method(axios, "create", () => http);
}

function makeApi(): any {
    let sourceCounter = 0;
    return {
        upsertKnowledgeSource: mock.fn(async (_params: any): Promise<any> => ({ knowledgeSourceId: `src-${++sourceCounter}` })),
        createKnowledgeChunk: mock.fn(async (_params: any): Promise<any> => ({})),
        deleteKnowledgeSource: mock.fn(async (_params: any): Promise<any> => ({})),
        createKnowledgeSource: mock.fn(async (_params: any): Promise<any> => ({ knowledgeSourceId: "unused" }))
    };
}

function config(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        oauthConnection: { consumerKey: "key", consumerSecret: "secret", instanceUrl: "https://acme.my.salesforce.com" },
        knowledgeApiName: "auto",
        recordType: "all",
        language: "en_US",
        summaryField: "none",
        contentField: "auto",
        agentFields: [],
        agentTags: [],
        salesforceTags: "both",
        supervisorFields: [],
        supervisorTags: ["supervisor"],
        chunkSize: 1800,
        syncMode: "full",
        lastSyncDate: "",
        maxDeletePercent: 25,
        maxRunMinutes: 12,
        ...overrides
    };
}

const run = (api: any, cfg: any, sources: any[] = []) =>
    (salesforceKnowledgeConnector as any).function({ config: cfg, api, sources });

describe("salesforceKnowledgeConnector", () => {
    beforeEach(() => { soqlQueries = []; });
    afterEach(() => mock.restoreAll());

    it("imports every published article with record type and data category tags", async () => {
        mockSalesforce();
        const api = makeApi();
        await run(api, config());

        assert.strictEqual(api.upsertKnowledgeSource.mock.callCount(), 2);
        const [first, second] = api.upsertKnowledgeSource.mock.calls.map((c) => c.arguments[0]);
        assert.strictEqual(first.externalIdentifier, "000001:agent");
        assert.strictEqual(first.name, "[SF:000001] Reset a password");
        assert.deepStrictEqual(first.tags, ["support-kb", "accounts"]);
        assert.deepStrictEqual(second.tags, ["partner-kb"]);
        assert.ok(api.createKnowledgeChunk.mock.callCount() >= 2);
        assert.strictEqual(api.deleteKnowledgeSource.mock.callCount(), 0);
        assert.ok(soqlQueries[0].includes("PublishStatus = 'Online'"));
    });

    it("skips unchanged articles without calling the API on the next sync", async () => {
        mockSalesforce();
        const firstApi = makeApi();
        await run(firstApi, config());
        const sources = firstApi.upsertKnowledgeSource.mock.calls.map((c, i) => ({
            knowledgeSourceId: `src-${i + 1}`,
            externalIdentifier: c.arguments[0].externalIdentifier,
            contentHashOrTimestamp: c.arguments[0].contentHashOrTimestamp
        }));

        const secondApi = makeApi();
        await run(secondApi, config(), sources);
        assert.strictEqual(secondApi.upsertKnowledgeSource.mock.callCount(), 0);
        assert.strictEqual(secondApi.deleteKnowledgeSource.mock.callCount(), 0);
    });

    it("updates a source when only its tags change", async () => {
        mockSalesforce();
        const firstApi = makeApi();
        await run(firstApi, config());
        const sources = firstApi.upsertKnowledgeSource.mock.calls.map((c, i) => ({
            knowledgeSourceId: `src-${i + 1}`,
            externalIdentifier: c.arguments[0].externalIdentifier,
            contentHashOrTimestamp: c.arguments[0].contentHashOrTimestamp
        }));

        const secondApi = makeApi();
        await run(secondApi, config({ agentTags: ["agent"] }), sources);
        assert.strictEqual(secondApi.upsertKnowledgeSource.mock.callCount(), 2);
        assert.ok(secondApi.upsertKnowledgeSource.mock.calls[0].arguments[0].tags.includes("agent"));
    });

    it("filters by record type using the Id from describe", async () => {
        mockSalesforce();
        const api = makeApi();
        await run(api, config({ recordType: "Support_KB" }));
        assert.ok(soqlQueries[0].includes("RecordTypeId = '012AA0000000001AAA'"));
        assert.strictEqual(api.upsertKnowledgeSource.mock.callCount(), 1);
    });

    it("deletes stale sources within Max Deletions (%)", async () => {
        mockSalesforce();
        const api = makeApi();
        const sources = [
            { knowledgeSourceId: "a", externalIdentifier: "000001:agent" },
            { knowledgeSourceId: "b", externalIdentifier: "000002:agent" },
            { knowledgeSourceId: "c", externalIdentifier: "000003:agent" },
            { knowledgeSourceId: "d", externalIdentifier: "000004:agent" }
        ];
        await run(api, config(), sources);
        // 2 stale of 4: the 25% limit allows 1, so nothing is deleted
        assert.strictEqual(api.deleteKnowledgeSource.mock.callCount(), 0);

        const api2 = makeApi();
        await run(api2, config({ maxDeletePercent: 50 }), sources);
        assert.deepStrictEqual(api2.deleteKnowledgeSource.mock.calls.map((c) => c.arguments[0].knowledgeSourceId).sort(), ["c", "d"]);
    });

    it("deletes nothing when Max Deletions (%) is 0", async () => {
        mockSalesforce();
        const api = makeApi();
        await run(api, config({ maxDeletePercent: 0 }), [
            { knowledgeSourceId: "x", externalIdentifier: "000099:agent" }
        ]);
        assert.strictEqual(api.deleteKnowledgeSource.mock.callCount(), 0);
    });

    it("removes a half-written source when a chunk fails, and keeps its old source", async () => {
        mockSalesforce();
        const api = makeApi();
        api.createKnowledgeChunk.mock.mockImplementation(async (params: any) => {
            if (params.text.includes("Reset a password")) throw new Error("chunk rejected");
            return {};
        });
        const old = { knowledgeSourceId: "old-1", externalIdentifier: "000001:agent", contentHashOrTimestamp: "stale" };
        await run(api, config({ maxDeletePercent: 100 }), [old]);

        const deleted = api.deleteKnowledgeSource.mock.calls.map((c) => c.arguments[0].knowledgeSourceId);
        assert.ok(deleted.includes("src-1"), "the half-written source is removed");
        assert.ok(!deleted.includes("old-1"), "the failed article's previous source is not treated as stale");
    });

    it("refuses a field selected both for agent content and as manager-only", async () => {
        mockSalesforce();
        const api = makeApi();
        await assert.rejects(
            run(api, config({ contentField: "KB_Content__c", supervisorFields: ["kb_content__c"] }), [{ knowledgeSourceId: "a", externalIdentifier: "000001:agent" }]),
            /KB_Content__c is selected for agent content.*Supervisor \/ Manager field/
        );
        assert.strictEqual(api.upsertKnowledgeSource.mock.callCount(), 0);
        assert.strictEqual(api.deleteKnowledgeSource.mock.callCount(), 0);
    });

    it("stops with the valid fields listed when a typed content or summary field does not exist", async () => {
        for (const wrong of [{ contentField: "Nope__c" }, { summaryField: "Typo" }, { agentFields: ["KB_Content__c", "Nope__c"] }]) {
            mockSalesforce();
            const api = makeApi();
            await assert.rejects(
                run(api, config(wrong), [{ knowledgeSourceId: "a", externalIdentifier: "000001:agent" }]),
                /Field\(s\) not found on FAQ__kav: .*Text fields on FAQ__kav: .*KB_Content__c.*Existing knowledge was kept/
            );
            assert.strictEqual(api.upsertKnowledgeSource.mock.callCount(), 0);
            assert.strictEqual(api.deleteKnowledgeSource.mock.callCount(), 0);
        }
    });

    it("keeps existing knowledge when a full sync returns no articles", async () => {
        mockSalesforce([]);
        const api = makeApi();
        await assert.rejects(run(api, config(), [{ knowledgeSourceId: "a", externalIdentifier: "000001:agent" }]), /returned no articles/);
        assert.strictEqual(api.deleteKnowledgeSource.mock.callCount(), 0);
    });
});
