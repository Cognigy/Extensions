import * as crypto from "crypto";

/** Cognigy limit for Knowledge Chunk text + metadata combined. */
export const COGNIGY_CHUNK_LIMIT = 2000;
/** Maximum Knowledge Chunks per Knowledge Source. */
export const MAX_CHUNKS_PER_SOURCE = 1000;
/** Longest value stored per metadata field. */
export const MAX_METADATA_VALUE = 150;
// Cognigy appends a suffix (e.g. "_scheduled") to the stored name and rejects names over 200
// characters, so 200 failed for long titles on a live sync. Stay well below.
const MAX_SOURCE_NAME = 180;
const MAX_SOURCE_TAGS = 50;
const SOURCE_TAG = /^[a-z0-9_-]+$/;

/**
 * Bump when chunking changes in a way the article text doesn't show: every
 * article is then re-imported on the next sync. "1" keeps the hash format of
 * v4.5.1, so upgrading doesn't re-import articles whose text is unchanged.
 */
export const CONTENT_VERSION = "1";
/** Chunk size of v4.5.1; other sizes are part of the hash. */
export const DEFAULT_CHUNK_SIZE = 1800;

export interface ArticleChunk {
    text: string;
    section: string;
}

/**
 * Remove C0/C1 control characters. Preserves tab, LF, CR, and all printable
 * Unicode so non-English article content (accented chars, CJK) is kept intact.
 */
export function sanitizeText(text: string): string {
    if (!text) return "";
    return text
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
        .replace(/[\x7F-\x9F]/g, "")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
}

/** HTML 4 Latin-1 entity names for code points 160 to 255, in order. */
const LATIN1_ENTITY_NAMES = ("nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 " +
    "acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil " +
    "Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc " +
    "Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml " +
    "eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml").split(" ");
const LATIN1_ENTITIES: Record<string, string> = {};
LATIN1_ENTITY_NAMES.forEach((name: string, i: number) => { LATIN1_ENTITIES[name] = String.fromCharCode(160 + i); });

const NAMED_ENTITIES: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ",
    ndash: "-", mdash: "-", hellip: "...", lsquo: "'", rsquo: "'",
    ldquo: "\"", rdquo: "\"", bull: "-", middot: "-", copy: "(c)",
    reg: "(R)", trade: "(TM)", euro: "EUR", pound: "GBP", deg: " degrees"
};

/**
 * Decode named and numeric HTML entities, e.g. &amp; &#39; &#8217; &#x2019; &eacute;
 * Entities that are not recognised are kept as written, so no text is lost.
 */
export function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match: string, entity: string) => {
        if (entity[0] === "#") {
            const code = entity[1].toLowerCase() === "x"
                ? parseInt(entity.slice(2), 16)
                : parseInt(entity.slice(1), 10);
            if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return " ";
            if (code === 0xa0) return " ";
            return String.fromCodePoint(code);
        }
        const named = NAMED_ENTITIES[entity.toLowerCase()] ?? LATIN1_ENTITIES[entity];
        return named !== undefined ? named : match;
    });
}

/**
 * Convert HTML from a Salesforce rich text field to Markdown.
 * Heading levels are shifted down by fieldDepth so the field-label heading
 * (## FieldName) sits above any headings inside the HTML content.
 *
 * e.g. fieldDepth=2: <h1> → ###, <h2> → ####
 *
 * Tag patterns end in (\s[^>]*)? so <b> doesn't match <br>, <i> doesn't
 * match <img>, <p> doesn't match <pre>, <a> doesn't match <abbr>, etc.
 */
export function htmlFieldToMarkdown(html: string, fieldDepth: number = 2): string {
    if (!html) return "";

    const shiftedH = (level: number) => "#".repeat(Math.min(level + fieldDepth, 6));
    const stripInner = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const attrs = "(?:\\s[^>]*)?";
    const tag = (name: string, flags: string = "gi") => new RegExp(`<${name}${attrs}>`, flags);
    const pair = (name: string) => new RegExp(`<(${name})${attrs}>([\\s\\S]*?)<\\/\\1\\s*>`, "gi");

    const md = html
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<(script|style|head)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi, "")
        .replace(pair("h[1-6]"), (_: string, name: string, t: string) => {
            const text = stripInner(t);
            return text ? `\n\n${shiftedH(Number(name[1]))} ${text}\n\n` : "";
        })
        .replace(pair("strong|b"), (_: string, __: string, t: string) => {
            const text = t.trim();
            return text ? `**${text}**` : "";
        })
        .replace(pair("em|i"), (_: string, __: string, t: string) => {
            const text = t.trim();
            return text ? `_${text}_` : "";
        })
        .replace(tag("ul"), "\n").replace(/<\/ul\s*>/gi, "\n")
        .replace(tag("ol"), "\n").replace(/<\/ol\s*>/gi, "\n")
        // List items: only the opening tag is needed, nested lists stay intact
        .replace(tag("li"), "\n- ").replace(/<\/li\s*>/gi, "")
        .replace(tag("table"), "\n").replace(/<\/table\s*>/gi, "\n")
        .replace(/<\/?t(?:head|body|foot)(?:\s[^>]*)?>/gi, "")
        .replace(tag("tr"), "\n").replace(/<\/tr\s*>/gi, " |")
        .replace(pair("th"), (_: string, __: string, t: string) => `| **${stripInner(t)}** `)
        .replace(pair("td"), (_: string, __: string, t: string) => `| ${stripInner(t)} `)
        .replace(/<\/p\s*>/gi, "\n\n").replace(tag("p"), "\n\n")
        .replace(/<\/div\s*>/gi, "\n").replace(tag("div"), "\n")
        .replace(/<br\s*\/?>/gi, "\n")
        // Links keep their destination: <a href="https://x">here</a> becomes [here](https://x)
        .replace(/<a\s[^>]*?href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a\s*>/gi, (_: string, __: string, href: string, inner: string) => {
            const label = stripInner(inner);
            const target = href.trim();
            if (!/^(https?:|mailto:|tel:)/i.test(target)) return label;
            if (!label || label === target) return target;
            return `[${label}](${target})`;
        })
        .replace(pair("a"), "$2")
        .replace(/<[^>]+>/g, "");

    const text = decodeEntities(md)
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        // No blank lines between list items
        .replace(/^(- .*)\n{2,}(?=- )/gm, "$1\n")
        .trim();

    return sanitizeText(text);
}

/**
 * Sanitize a string for use as a Cognigy knowledge source name.
 * Same rules as v4.5.1 (proven in production, e.g. "[SF:000123] Title"),
 * plus control characters removed and a length limit.
 */
export function sanitizeSourceName(name: string): string {
    return sanitizeText(name)
        .replace(/–|—/g, "-")
        .replace(/&/g, "and")
        .replace(/[^\p{L}\p{N}\s:[\]\-]/gu, " ")
        .replace(/\s{2,}/g, " ")
        .replace(/-{2,}/g, "-")
        .trim()
        .slice(0, MAX_SOURCE_NAME)
        .trim();
}

/** Return true if the string is a valid Salesforce API identifier. */
export function isValidSfApiName(name: string): boolean {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
}

/** Return true if the string looks like a valid Salesforce language code. */
export function isValidLanguageCode(lang: string): boolean {
    return /^[a-z]{2,3}(_[A-Za-z0-9]{2,8})*$/.test(lang);
}

/**
 * Normalise a Last Sync Date into a SOQL datetime literal. A date without a
 * time becomes midnight UTC, because SOQL rejects date-only values for
 * datetime fields such as LastModifiedDate. Returns null when invalid.
 */
export function toSoqlDateTime(value: string): string | null {
    const raw = (value || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw}T00:00:00Z`;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(raw)) {
        return Number.isNaN(Date.parse(raw)) ? null : raw;
    }
    return null;
}

/**
 * Normalise and validate Source Tags. Cognigy only accepts lowercase letters, numbers,
 * hyphens and underscores, and people type "Agent" or "Agent Copilot", so case is
 * folded and spaces become hyphens instead of failing the whole sync. Anything else
 * that is not allowed (punctuation, accents) is still rejected.
 */
export function cleanTags(value: unknown): string[] {
    const tags = Array.isArray(value)
        ? [...new Set(value.map((tag: unknown) => String(tag).trim().toLowerCase().replace(/\s+/g, "-")).filter(Boolean))]
        : [];
    const invalid = tags.find((tag: string) => !SOURCE_TAG.test(tag));
    if (invalid) {
        throw new Error(`Invalid Source Tag "${invalid}". Use letters, numbers, hyphens and underscores only (they are lowercased, and spaces become hyphens).`);
    }
    return tags.slice(0, MAX_SOURCE_TAGS);
}

/**
 * Turns a Salesforce value (record type name, data category) into a valid Source Tag:
 * "Support KB" becomes "support-kb". Returns "" when nothing usable is left.
 */
export function slugTag(value: unknown): string {
    return String(value ?? "")
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60);
}

/** Merge tag lists, de-duplicated, capped at Cognigy's tag limit. */
export function mergeTags(...lists: string[][]): string[] {
    return [...new Set(([] as string[]).concat(...lists).filter(Boolean))].slice(0, MAX_SOURCE_TAGS);
}

/** Trim and de-duplicate a list of field API names. */
export function cleanFieldList(value: unknown): string[] {
    return Array.isArray(value)
        ? [...new Set(value.map((field: unknown) => String(field).trim()).filter(Boolean))]
        : [];
}

/**
 * contentHashOrTimestamp of an article source: the first 12 hex chars of the
 * SHA-256 of its Markdown, as in v4.5.1. A non-default chunk size or a newer
 * CONTENT_VERSION is added to the hashed text, so changing either re-imports.
 */
export function contentHash(articleMarkdown: string, chunkSize: number = DEFAULT_CHUNK_SIZE, extraTags: string[] = [], metadata: string[] = []): string {
    let text = articleMarkdown;
    // Chunk metadata (language, article URL) too, so a metadata-only change updates the source
    if (metadata.length > 0) text += `\n|meta=${metadata.join("|")}`;
    // The source's tags are part of the hash, so a changed tag setting, category or record type updates the source
    if (extraTags.length > 0) text += `\n|tags=${[...extraTags].sort().join(",")}`;
    if (chunkSize !== DEFAULT_CHUNK_SIZE) text += `\n|chunkSize=${chunkSize}`;
    if (CONTENT_VERSION !== "1") text += `\n|v=${CONTENT_VERSION}`;
    return crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/** Field API name → heading label, e.g. Processing_Steps_Text__c → Processing Steps Text */
export function fieldLabel(field: string): string {
    return field.replace(/__c$/i, "").replace(/_/g, " ").trim();
}

/**
 * Build a Markdown document from a Salesforce article's fields.
 *
 *   # Article Title
 *   ## Field Label
 *   <field content as markdown>
 *   ## Next Field Label
 *   ...
 *
 * Note: the standard Salesforce Summary field is intentionally excluded.
 * Add "Summary" to agentFields if you want it as a dedicated chunk, since
 * including it automatically duplicates content when Summary == Overview__c.
 */
/**
 * Plain long text, kept as written: only control characters and extra spaces are removed.
 * A line starting with "#" is escaped so it isn't read as a section heading.
 */
export function plainFieldToMarkdown(text: string): string {
    if (!text) return "";
    return sanitizeText(text.replace(/\r\n?/g, "\n"))
        .replace(/^(#+)(\s)/gm, "\\$1$2")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/**
 * Article Markdown: title, then one section per field. Fields in richTextFields are
 * converted from HTML; other fields are plain text. Without richTextFields every
 * field is treated as rich text.
 */
export function buildArticleText(title: string, fields: string[], article: Record<string, unknown>, richTextFields?: Set<string>): string {
    const sections: string[] = [];

    if (title) sections.push(`# ${sanitizeText(title)}`);

    for (const field of fields) {
        const raw = article[field];
        if (raw === null || raw === undefined || raw === "") continue;
        const content = !richTextFields || richTextFields.has(field)
            ? htmlFieldToMarkdown(String(raw), 2)
            : plainFieldToMarkdown(String(raw));
        if (!content) continue;
        sections.push(`## ${fieldLabel(field)}\n\n${content}`);
    }

    return sections.join("\n\n");
}

/** Article Markdown without its title line. */
export function articleBody(markdown: string): string {
    return markdown.replace(/^#\s[^\n]*\n?/, "").trim();
}

function truncate(value: string, max: number): string {
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** Chunk metadata stored with every chunk of an article. */
export function chunkMetadata(
    articleNumber: string,
    role: string,
    url: string,
    section: string,
    language: string
): Record<string, string> {
    const data: Record<string, string> = {
        articleNumber: truncate(articleNumber, MAX_METADATA_VALUE),
        role,
        url: truncate(url, 500)
    };
    if (section) data.section = truncate(section, MAX_METADATA_VALUE);
    if (language) data.language = truncate(language, MAX_METADATA_VALUE);
    return data;
}

/**
 * Characters available for chunk text once the metadata is accounted for.
 * longestSection is the longest section label the article can produce.
 */
export function chunkTextBudget(
    chunkSize: number,
    metadataWithoutSection: Record<string, string>,
    longestSection: string = "x".repeat(MAX_METADATA_VALUE)
): number {
    const worstCase = JSON.stringify({
        ...metadataWithoutSection,
        section: truncate(longestSection, MAX_METADATA_VALUE)
    });
    return Math.max(Math.min(chunkSize, COGNIGY_CHUNK_LIMIT - worstCase.length - 20), 300);
}

/**
 * Split article Markdown into RAG-optimised chunks.
 * Splits at H2 (field-level) boundaries only; every chunk is prefixed with
 * the article's H1 title for context.
 */
export function chunkArticleMarkdown(markdown: string, maxChars: number = 1800): ArticleChunk[] {
    const effective = Math.max(maxChars, 300);

    const titleMatch = markdown.match(/^#\s+(.+)$/m);
    // Keep at least half of every chunk for content, even with a very long title
    const titlePrefix = titleMatch ? `# ${truncate(titleMatch[1].trim(), Math.floor(effective / 2))}\n\n` : "";

    const lines = markdown.split("\n");
    const sections: Array<{ level: number; heading: string; content: string }> = [];
    let curLevel = 0;
    let curHeading = "";
    let curLines: string[] = [];
    let started = false;

    for (const line of lines) {
        const m = line.match(/^(#{1,2})\s+(.+)$/);
        if (m) {
            if (started) {
                sections.push({ level: curLevel, heading: curHeading, content: curLines.join("\n").trim() });
            }
            curLevel = m[1].length;
            curHeading = m[2].trim();
            curLines = [];
            started = true;
        } else if (started) {
            curLines.push(line);
        }
    }
    if (started) {
        sections.push({ level: curLevel, heading: curHeading, content: curLines.join("\n").trim() });
    }

    const chunks: ArticleChunk[] = [];

    for (const section of sections) {
        if (section.level === 1) {
            if (!section.content.trim()) continue;
            for (const sub of splitAtBoundaries(section.content, effective - titlePrefix.length)) {
                chunks.push({ text: titlePrefix + sub, section: "" });
            }
            continue;
        }

        const fullText = `${titlePrefix}## ${section.heading}\n\n${section.content}`;
        if (fullText.length <= effective) {
            chunks.push({ text: fullText, section: section.heading });
            continue;
        }
        const headingLineCont = `## ${section.heading} (continued)\n\n`;
        const subMax = Math.max(effective - titlePrefix.length - headingLineCont.length, 100);
        const subTexts = splitAtBoundaries(section.content, subMax);
        subTexts.forEach((sub: string, i: number) => {
            const cont = i > 0 ? " (continued)" : "";
            chunks.push({
                text: `${titlePrefix}## ${section.heading}${cont}\n\n${sub}`,
                section: section.heading
            });
        });
    }

    if (chunks.length === 0 && markdown.trim()) {
        return splitAtBoundaries(markdown, effective).map((t: string) => ({ text: t, section: "" }));
    }

    return chunks
        // Drop chunks that only hold headings; keep any real content, however short
        .filter((c: ArticleChunk) => c.text.replace(/^#{1,6}[^\n]*\n?/gm, "").trim().length > 0);
}

/** Split text at the most natural boundary below maxChars: paragraph, line, sentence, word. */
export function splitAtBoundaries(text: string, maxChars: number): string[] {
    if (text.length <= maxChars) return [text];

    const chunks: string[] = [];
    let remaining = text;

    while (remaining.length > 0) {
        if (remaining.length <= maxChars) {
            chunks.push(remaining.trim());
            break;
        }

        let splitAt = remaining.lastIndexOf("\n\n", maxChars);
        if (splitAt < maxChars * 0.4) splitAt = remaining.lastIndexOf("\n", maxChars);
        if (splitAt < maxChars * 0.4) {
            const sentence = remaining.lastIndexOf(". ", maxChars - 1);
            splitAt = sentence > 0 ? sentence + 1 : sentence;
        }
        if (splitAt < maxChars * 0.4) splitAt = remaining.lastIndexOf(" ", maxChars);
        if (splitAt <= 0) splitAt = maxChars;

        const chunk = remaining.substring(0, splitAt).trim();
        if (chunk.length > 0) chunks.push(chunk);
        remaining = remaining.substring(splitAt).trim();
    }

    return chunks.filter((c: string) => c.length > 0);
}
