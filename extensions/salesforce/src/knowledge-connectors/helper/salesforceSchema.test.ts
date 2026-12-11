import * as assert from "node:assert";
import { describe, it } from "node:test";
import { normalizeInstanceUrl } from "../../authenticate";
import {
    autoContentFields,
    canonicalFields,
    chooseKnowledgeObject,
    describeContentFields,
    knowledgeObjects,
    missingFields,
    recordTypeCondition
} from "./salesforceSchema";

describe("normalizeInstanceUrl", () => {
    it("fixes the URLs people copy from the browser", () => {
        assert.strictEqual(normalizeInstanceUrl("https://acme.my.salesforce-setup.com/lightning/setup/SetupOneHome/home/"), "https://acme.my.salesforce.com");
        assert.strictEqual(normalizeInstanceUrl("https://acme.lightning.force.com/lightning/page/home"), "https://acme.my.salesforce.com");
        assert.strictEqual(normalizeInstanceUrl("https://acme--dev.sandbox.lightning.force.com/"), "https://acme--dev.sandbox.my.salesforce.com");
        assert.strictEqual(normalizeInstanceUrl(" acme.my.salesforce.com/ "), "https://acme.my.salesforce.com");
    });

    it("rejects a Cognigy URL entered by mistake", () => {
        assert.throws(() => normalizeInstanceUrl("https://cognigy-endpoint-na1.nicecxone.com/abc"), /Cognigy or CXone address/);
        assert.throws(() => normalizeInstanceUrl("https://endpoint-trial.cognigy.ai/abc"), /Cognigy or CXone address/);
    });

    it("accepts Salesforce domains that contain the word cognigy", () => {
        assert.strictEqual(normalizeInstanceUrl("https://cognigy.my.salesforce.com"), "https://cognigy.my.salesforce.com");
        assert.strictEqual(normalizeInstanceUrl("https://cognigy-demo.lightning.force.com/"), "https://cognigy-demo.my.salesforce.com");
    });
});

const sobjects = [
    { name: "Account", label: "Account" },
    { name: "FAQ__kav", label: "FAQ" },
    { name: "Knowledge__kav", label: "Knowledge" }
];

describe("chooseKnowledgeObject", () => {
    it("lists *__kav objects with the standard one first", () => {
        assert.deepStrictEqual(knowledgeObjects(sobjects).map((o) => o.name), ["Knowledge__kav", "FAQ__kav"]);
    });

    it("auto-detect prefers the standard object, or the only one", () => {
        assert.strictEqual(chooseKnowledgeObject("auto", sobjects), "Knowledge__kav");
        assert.strictEqual(chooseKnowledgeObject("", [{ name: "FAQ__kav" }]), "FAQ__kav");
    });

    it("asks to choose when there are several custom objects", () => {
        assert.throws(() => chooseKnowledgeObject("auto", [{ name: "FAQ__kav" }, { name: "HowTo__kav" }]), /Several Knowledge objects/);
    });

    it("names the readable objects when the configured one is missing", () => {
        assert.throws(() => chooseKnowledgeObject("Knowledge_Article__kav", sobjects), /Knowledge__kav, FAQ__kav/);
        assert.strictEqual(chooseKnowledgeObject("faq__kav", sobjects), "FAQ__kav");
    });
});

const fields = [
    { name: "Title", label: "Title", type: "string", custom: false },
    { name: "Summary", label: "Summary", type: "textarea", custom: false },
    { name: "KB_Content__c", label: "KB Content", type: "textarea", extraTypeInfo: "richtextarea", custom: true },
    { name: "Manager_Notes__c", label: "Manager Notes", type: "textarea", custom: true },
    { name: "Category__c", label: "Category", type: "picklist", custom: true }
];

describe("field helpers", () => {
    it("auto-detects custom long and rich text fields, minus Summary and exclusions", () => {
        assert.deepStrictEqual(autoContentFields(fields), ["KB_Content__c", "Manager_Notes__c"]);
        assert.deepStrictEqual(autoContentFields(fields, ["manager_notes__c"]), ["KB_Content__c"]);
    });

    it("finds fields the object doesn't have, case-insensitively", () => {
        assert.deepStrictEqual(missingFields(fields, ["kb_content__c", "Overview__c"]), ["Overview__c"]);
    });

    it("describes the text fields for error messages", () => {
        assert.strictEqual(describeContentFields(fields), "Summary (Summary), KB Content (KB_Content__c), Manager Notes (Manager_Notes__c)");
    });
});

describe("recordTypeCondition", () => {
    const infos = [
        { name: "Support KB", developerName: "Support_KB", recordTypeId: "012AA0000000001AAA", active: true, available: true },
        { name: "Partner_KB", developerName: "Partner_KB", recordTypeId: "012AA0000000002AAA", active: true, available: true },
        { name: "Master", developerName: "Master", recordTypeId: "012000000000000AAA", active: true, available: true }
    ];

    it("adds no condition for all or empty", () => {
        assert.strictEqual(recordTypeCondition("all", infos), "");
        assert.strictEqual(recordTypeCondition("", infos), "");
        assert.strictEqual(recordTypeCondition(undefined as any, infos), "");
    });

    it("filters by the record type Id found by Developer Name or label", () => {
        assert.strictEqual(recordTypeCondition("Support_KB", infos), "RecordTypeId = '012AA0000000001AAA'");
        assert.strictEqual(recordTypeCondition("support_kb", infos), "RecordTypeId = '012AA0000000001AAA'");
        assert.strictEqual(recordTypeCondition("Support KB", infos), "RecordTypeId = '012AA0000000001AAA'");
    });

    it("maps master to articles without a record type", () => {
        assert.strictEqual(recordTypeCondition("master", infos), "RecordTypeId = null");
    });

    it("rejects an unknown record type and lists the real ones", () => {
        assert.throws(() => recordTypeCondition("Nope", infos, "FAQ__kav"), /"Nope" was not found on FAQ__kav.*Support KB \(Support_KB\), Partner_KB \(Partner_KB\)/);
    });

    it("never lets text from the setting into the query", () => {
        assert.throws(() => recordTypeCondition("Support_KB' OR Id != null", infos), /was not found/);
    });
});

describe("canonicalFields", () => {
    it("returns the describe spelling of fields matched case-insensitively", () => {
        const fields = [{ name: "Manager_Notes__c" }, { name: "Details__c" }];
        assert.deepStrictEqual(canonicalFields(fields, ["manager_notes__c", "DETAILS__C", "Missing__c"]), ["Manager_Notes__c", "Details__c"]);
    });
});
