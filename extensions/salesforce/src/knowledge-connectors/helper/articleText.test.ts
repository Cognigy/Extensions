import * as assert from "assert";
import { describe, it } from "node:test";
import {
    buildArticleText,
    chunkArticleMarkdown,
    chunkMetadata,
    chunkTextBudget,
    cleanTags,
    contentHash,
    mergeTags,
    slugTag,
    COGNIGY_CHUNK_LIMIT,
    contentHash,
    decodeEntities,
    htmlFieldToMarkdown,
    sanitizeSourceName,
    toSoqlDateTime
} from "./articleText";

describe("htmlFieldToMarkdown", () => {
    it("keeps line breaks next to bold text (<b> must not match <br>)", () => {
        assert.strictEqual(
            htmlFieldToMarkdown("line one<br>line two <b>Bold</b>"),
            "line one\nline two **Bold**"
        );
    });

    it("doesn't treat <img> as italic or <pre> as a paragraph", () => {
        const md = htmlFieldToMarkdown("<img src=\"x.png\">Text <i>here</i><pre>code</pre>");
        assert.strictEqual(md, "Text _here_code");
    });

    it("decodes numeric and named entities", () => {
        assert.strictEqual(decodeEntities("It&#8217;s &amp; &#x2019;ok&#39; &nbsp;&mdash;"), "It’s & ’ok'  -");
        assert.strictEqual(decodeEntities("Caf&eacute; &Uuml;ber &frac12; &szlig;"), "Café Über ½ ß");
        assert.strictEqual(decodeEntities("keep &unknownthing; as is"), "keep &unknownthing; as is");
        assert.strictEqual(htmlFieldToMarkdown("<p>Don&#8217;t&nbsp;wait</p>"), "Don’t wait");
    });

    it("converts lists, nested lists, tables and shifted headings", () => {
        const md = htmlFieldToMarkdown(
            "<h1>Steps</h1><ol><li>First<ul><li>Sub</li></ul></li><li>Second</li></ol>" +
            "<table><tr><th>Plan</th><th>Fee</th></tr><tr><td>Basic</td><td>$5</td></tr></table>"
        );
        assert.match(md, /^### Steps/);
        assert.match(md, /- First\n- Sub\n- Second/);
        assert.match(md, /\| \*\*Plan\*\* \| \*\*Fee\*\* \|\n\| Basic \| \$5 \|/);
    });

    it("drops scripts, styles and comments", () => {
        assert.strictEqual(
            htmlFieldToMarkdown("<style>.a{}</style><!-- note --><p>Hi</p><script>alert(1)</script>"),
            "Hi"
        );
    });
});

describe("sanitizeSourceName", () => {
    it("keeps long names at or below 180 characters", () => {
        const name = sanitizeSourceName(`[SF:000001076] ${"I completed my secondary studies ".repeat(20)}`);
        assert.ok(name.length <= 180, String(name.length));
        assert.strictEqual(name, name.trim());
    });

    it("keeps letters, numbers, spaces, hyphens and brackets", () => {
        assert.strictEqual(
            sanitizeSourceName("[SF:000123] Fees & charges: what’s included? (2026) — café"),
            "[SF:000123] Fees and charges: what s included 2026 - café"
        );
    });
});

describe("toSoqlDateTime", () => {
    it("accepts dates and datetimes, rejects anything else", () => {
        assert.strictEqual(toSoqlDateTime("2026-01-01"), "2026-01-01T00:00:00Z");
        assert.strictEqual(toSoqlDateTime("2026-01-01T10:00:00Z"), "2026-01-01T10:00:00Z");
        assert.strictEqual(toSoqlDateTime("2026-01-01T10:00:00+10:00"), "2026-01-01T10:00:00+10:00");
        assert.strictEqual(toSoqlDateTime("2026-01-01T10:00Z OR Id != null"), null);
        assert.strictEqual(toSoqlDateTime("yesterday"), null);
    });
});

describe("cleanTags", () => {
    it("trims, lowercases, hyphenates spaces and de-duplicates", () => {
        assert.deepStrictEqual(cleanTags([" agent ", "agent", "kb_1"]), ["agent", "kb_1"]);
        assert.deepStrictEqual(cleanTags(["Agent", "AGENT", "Agent Copilot"]), ["agent", "agent-copilot"]);
        assert.deepStrictEqual(cleanTags(undefined), []);
    });

    it("still rejects characters Cognigy does not allow", () => {
        assert.throws(() => cleanTags(["agent!"]), /Invalid Source Tag "agent!"/);
        assert.throws(() => cleanTags(["café"]), /Invalid Source Tag/);
    });
});

describe("chunkArticleMarkdown", () => {
    const article = {
        Overview__c: "<p>Short overview of the product and who it is for.</p>",
        Details__c: `<p>${"A sentence about the details of this product. ".repeat(80)}</p>`,
        Empty__c: ""
    };
    const markdown = buildArticleText("Fees", ["Overview__c", "Details__c", "Empty__c"], article);

    it("splits per field, prefixes the title and marks continuations", () => {
        const chunks = chunkArticleMarkdown(markdown, 1000);
        assert.ok(chunks.length >= 4);
        assert.ok(chunks.every((c) => c.text.startsWith("# Fees\n\n## ")));
        assert.strictEqual(chunks[0].section, "Overview");
        assert.ok(chunks.slice(2).every((c) => c.text.includes("## Details (continued)")));
        assert.ok(chunks.every((c) => c.text.length <= 1000));
    });

    it("keeps text plus metadata within the Cognigy chunk limit", () => {
        const url = `https://example.my.salesforce.com/lightning/articles/${"k".repeat(18)}`;
        const base = chunkMetadata("000001234", "supervisor", url, "", "en_US");
        const budget = chunkTextBudget(1900, base);
        for (const chunk of chunkArticleMarkdown(markdown, budget)) {
            const data = chunkMetadata("000001234", "supervisor", url, chunk.section, "en_US");
            assert.ok(chunk.text.length + JSON.stringify(data).length <= COGNIGY_CHUNK_LIMIT);
        }
    });
});

describe("contentHash", () => {
    it("preserves the v4.5.1 hash for unchanged Markdown", () => {
        assert.strictEqual(contentHash("article text"), "d5095ae70fdd");
    });

    it("changes when Markdown or a non-default chunk size changes", () => {
        assert.notStrictEqual(contentHash("article text"), contentHash("changed text"));
        assert.notStrictEqual(contentHash("article text"), contentHash("article text", 1000));
    });
});

describe("slugTag and mergeTags", () => {
    it("turns Salesforce names into valid tags", () => {
        assert.strictEqual(slugTag("Support KB"), "support-kb");
        assert.strictEqual(slugTag("Partner_KB"), "partner_kb");
        assert.strictEqual(slugTag("  Café & Bar! "), "cafe-bar");
        assert.strictEqual(slugTag("***"), "");
        assert.strictEqual(slugTag(undefined), "");
    });

    it("merges without duplicates or empties", () => {
        assert.deepStrictEqual(mergeTags(["agent"], ["support-kb", "agent", ""]), ["agent", "support-kb"]);
    });
});

describe("contentHash with Salesforce tags", () => {
    it("is unchanged without tags and changes when the tags change", () => {
        assert.strictEqual(contentHash("x", 1800, []), contentHash("x", 1800));
        assert.notStrictEqual(contentHash("x", 1800, ["a"]), contentHash("x", 1800));
        assert.notStrictEqual(contentHash("x", 1800, ["a"]), contentHash("x", 1800, ["b"]));
        assert.strictEqual(contentHash("x", 1800, ["b", "a"]), contentHash("x", 1800, ["a", "b"]));
    });
});

describe("chunkArticleMarkdown keeps short content", () => {
    it("keeps a section with only a few characters and drops heading-only chunks", () => {
        const chunks = chunkArticleMarkdown("# Title\n\n## Phone\n\nCall 12345\n\n## Empty\n\n", 1800);
        assert.strictEqual(chunks.length, 1);
        assert.ok(chunks[0].text.includes("Call 12345"));
    });

    it("does not cut the list at 1000 chunks (the connector rejects oversized articles)", () => {
        const body = Array.from({ length: 6000 }, (_, i) => `Paragraph number ${i} with enough words to stand alone.`).join("\n\n");
        const chunks = chunkArticleMarkdown(`# Big\n\n## Body\n\n${body}`, 300);
        assert.ok(chunks.length > 1000);
    });
});

describe("links, plain text and metadata", () => {
    it("keeps link destinations as Markdown links", () => {
        const md = htmlFieldToMarkdown('<p>Reset your password <a href="https://accounts.example/reset">here</a> or <a href="mailto:help@example.com">help@example.com</a>.</p>');
        assert.ok(md.includes("[here](https://accounts.example/reset)"), md);
        assert.ok(md.includes("mailto:help@example.com"), md);
        assert.strictEqual(htmlFieldToMarkdown('<a href="javascript:alert(1)">Click</a>'), "Click");
    });

    it("keeps plain long text as written", () => {
        const text = buildArticleText("T", ["Notes__c"], { Notes__c: "Keep 1 < 5 and 10 > 2.\n## not a heading" }, new Set<string>());
        assert.ok(text.includes("Keep 1 < 5 and 10 > 2."), text);
        assert.ok(text.includes("\\## not a heading"), text);
    });

    it("converts only the rich text fields from HTML", () => {
        const text = buildArticleText("T", ["Body__c", "Notes__c"], { Body__c: "<p>Hello <b>there</b></p>", Notes__c: "<b> stays</b>" }, new Set(["Body__c"]));
        assert.ok(text.includes("Hello **there**"), text);
        assert.ok(text.includes("<b> stays</b>"), text);
    });

    it("changes the hash when only the chunk metadata changes", () => {
        assert.notStrictEqual(contentHash("x", 1800, [], ["en_US", "https://a"]), contentHash("x", 1800, [], ["de", "https://a"]));
        assert.strictEqual(contentHash("x", 1800, [], []), contentHash("x", 1800));
    });
});
