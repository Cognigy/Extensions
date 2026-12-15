import * as assert from "node:assert";
import { describe, it } from "node:test";
import { salesforceKnowledgeConnector } from "./salesforceKnowledgeConnector";

// Cognigy rejects the whole extension upload ("Validation failed. Invalid value for
// field 'properties.knowledge[0].fields[n].description'") when a description is too
// long. 226 characters failed; 197 is known to pass, so stay at or below 200.
const MAX_DESCRIPTION = 200;

describe("Knowledge Connector descriptor limits", () => {
    it(`keeps every field description at or below ${MAX_DESCRIPTION} characters`, () => {
        const tooLong = (salesforceKnowledgeConnector.fields as readonly any[])
            .filter((f) => typeof f.description === "string" && f.description.length > MAX_DESCRIPTION)
            .map((f) => `${f.key} (${f.description.length})`);
        assert.deepStrictEqual(tooLong, []);
    });

    // Cognigy does not run optionsResolver on Knowledge Connector fields and the API accepts
    // any string, so org-specific values are plain text inputs that the connector validates.
    it("uses plain text inputs without optionsResolver for org-specific values", () => {
        const fields = salesforceKnowledgeConnector.fields as readonly any[];
        for (const key of ["knowledgeApiName", "recordType", "summaryField", "contentField"]) {
            const field = fields.find((f) => f.key === key);
            assert.strictEqual(field?.type, "text", `${key} type`);
            assert.strictEqual(field?.optionsResolver, undefined, `${key} optionsResolver`);
        }
        assert.strictEqual(fields.some((f) => f.optionsResolver), false);
    });
});
