/**
 * Pure helpers that read Salesforce describe results, so the Knowledge Connector can
 * find the Knowledge object and its text fields itself instead of relying on field
 * names typed by hand. Kept free of I/O so they are easy to test.
 */

export interface ISObjectSummary {
    name: string;
    label?: string;
    queryable?: boolean;
}

export interface ISObjectField {
    name: string;
    label?: string;
    type?: string;
    extraTypeInfo?: string | null;
    custom?: boolean;
    length?: number;
}

/** Knowledge article version objects (`*__kav`) the user can query, standard names first. */
export function knowledgeObjects(sobjects: ISObjectSummary[]): ISObjectSummary[] {
    const preferred = ["Knowledge__kav", "Knowledge_Article__kav"];
    return (sobjects ?? [])
        .filter((o) => /__kav$/i.test(o?.name ?? "") && o.queryable !== false)
        .sort((a, b) => {
            const pa = preferred.indexOf(a.name);
            const pb = preferred.indexOf(b.name);
            if (pa !== pb) return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb);
            return a.name.localeCompare(b.name);
        });
}

/** Long text and rich text fields: the ones that hold article content. */
export function isContentField(field: ISObjectField): boolean {
    return field?.type === "textarea";
}

const SUMMARY_NAMES = /^summary$/i;

/**
 * Fields to import when the user picked none: every custom long text or rich text
 * field, in describe order, minus the excluded ones (e.g. supervisor fields).
 * The standard Summary field is left out (it can be chosen as the Summary Field).
 */
export function autoContentFields(fields: ISObjectField[], exclude: string[] = []): string[] {
    const skip = new Set(exclude.map((f) => f.toLowerCase()));
    return (fields ?? [])
        .filter((f) => isContentField(f) && f.custom && !SUMMARY_NAMES.test(f.name) && !skip.has(f.name.toLowerCase()))
        .map((f) => f.name);
}

/** Wanted field names that the object does not have (case-insensitive, like SOQL). */
export function missingFields(fields: ISObjectField[], wanted: string[]): string[] {
    const have = new Set((fields ?? []).map((f) => f.name.toLowerCase()));
    return wanted.filter((w) => !have.has(w.toLowerCase()));
}

/**
 * The object's own spelling of each wanted field that exists (SOQL accepts any case,
 * but records come back with the describe spelling, e.g. Manager_Notes__c).
 */
export function canonicalFields(fields: ISObjectField[], wanted: string[]): string[] {
    const byLower = new Map((fields ?? []).map((f) => [f.name.toLowerCase(), f.name] as [string, string]));
    return wanted.map((w) => byLower.get(w.toLowerCase())).filter((n): n is string => Boolean(n));
}

/** "Label (Api_Name__c)" list of the content fields, for error messages. */
export function describeContentFields(fields: ISObjectField[]): string {
    const names = (fields ?? []).filter(isContentField).map((f) => (f.label ? `${f.label} (${f.name})` : f.name));
    return names.length > 0 ? names.join(", ") : "none found";
}

/**
 * The object to sync. An explicit name wins. With "auto" (or empty) the standard
 * Knowledge object is used when present, otherwise the only `__kav` object; when
 * there are several custom ones the user has to choose.
 */
export function chooseKnowledgeObject(configured: string, sobjects: ISObjectSummary[]): string {
    const value = (configured ?? "").trim();
    const candidates = knowledgeObjects(sobjects);
    if (value && value.toLowerCase() !== "auto") {
        const match = candidates.find((o) => o.name.toLowerCase() === value.toLowerCase());
        if (match) return match.name;
        const list = candidates.map((o) => o.name).join(", ") || "none";
        throw new Error(`Knowledge object "${value}" was not found or is not readable by the Connected App user. Knowledge objects this user can read: ${list}.`);
    }
    if (candidates.length === 0) {
        throw new Error("No Salesforce Knowledge object (*__kav) is readable by the Connected App user. Check that Lightning Knowledge is enabled and the Run As user has the Knowledge User licence and read access.");
    }
    if (candidates.length === 1 || /^knowledge(_article)?__kav$/i.test(candidates[0].name)) {
        return candidates[0].name;
    }
    throw new Error(`Several Knowledge objects found (${candidates.map((o) => o.name).join(", ")}). Choose one in "Knowledge Object".`);
}


export interface IRecordTypeInfo {
    name?: string;
    developerName?: string;
    recordTypeId?: string;
    active?: boolean;
    available?: boolean;
    master?: boolean;
}

/** Dropdown value for articles that have no record type (the "Master" record type). */
export const NO_RECORD_TYPE = "master";

/**
 * SOQL condition for the "Article Record Type" setting, built from the object's own
 * describe so only a real record type Id ever reaches the query.
 *
 * - "all" or empty: no filter (returns "").
 * - "master": articles without a record type (`RecordTypeId = null`).
 * - anything else: the record type with that Developer Name (or label), by Id.
 *
 * A name that does not exist on the object is an error that lists the ones that do,
 * rather than a silent empty sync that would then delete the existing knowledge.
 */
export function recordTypeCondition(configured: string, infos: IRecordTypeInfo[], objectName = "the Knowledge object"): string {
    const value = (configured ?? "").trim();
    if (!value || value.toLowerCase() === "all") return "";
    if (value.toLowerCase() === NO_RECORD_TYPE) return "RecordTypeId = null";
    const usable = (infos ?? []).filter((r) => !r.master && r.developerName !== "Master" && r.recordTypeId);
    const match = usable.find((r) => r.developerName?.toLowerCase() === value.toLowerCase())
        ?? usable.find((r) => r.name?.toLowerCase() === value.toLowerCase());
    if (!match || !/^[A-Za-z0-9]{15,18}$/.test(match.recordTypeId as string)) {
        const list = usable.map((r) => `${r.name} (${r.developerName})`).join(", ") || "none";
        throw new Error(`Article Record Type "${value}" was not found on ${objectName}. Record types the Connected App user can see: ${list}. Choose "All record types" to import everything.`);
    }
    return `RecordTypeId = '${match.recordTypeId}'`;
}

/** The record type name for log lines, or "all record types". */
export function describeRecordType(configured: string, infos: IRecordTypeInfo[]): string {
    const value = (configured ?? "").trim();
    if (!value || value.toLowerCase() === "all") return "all record types";
    if (value.toLowerCase() === NO_RECORD_TYPE) return "no record type (Master)";
    const match = (infos ?? []).find((r) => r.developerName?.toLowerCase() === value.toLowerCase() || r.name?.toLowerCase() === value.toLowerCase());
    return match?.name ? `record type "${match.name}"` : `record type "${value}"`;
}
