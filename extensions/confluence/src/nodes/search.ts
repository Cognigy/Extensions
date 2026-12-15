import { ConfluenceError, invalid, malformed } from "../client";
import { type ListResponse, linkNext } from "../pagination";
import {
	type ContentOptions,
	contentFields,
	contentOf,
	filterFields,
	fits,
	flowNode,
	isSavedListing,
	limitField,
	limitOf,
	pageCql,
	spaceField,
	spaceKeys,
} from "./common";
import type { Page } from "./getAllPages";
import { pageContent } from "./pageContent";

type SearchItem = Page & {
	body?: { plainText?: { value: string }; markdown?: { value: string } };
	contentTruncated?: boolean;
};
type SearchResponse = ListResponse<SearchItem> & {
	truncated?: boolean;
	nextCursor?: string;
};

// Provider metadata may echo the CQL in self, next and nested resource links.
// Never modify text stored in a page's body.
function scrubLinks(value: unknown, isLink = false): void {
	if (!value || typeof value !== "object") return;
	for (const [key, child] of Object.entries(value)) {
		const links = isLink || key === "_links" || key === "_expandable";
		if (!isLink && /^(?:cql|cqlQuery|query)$/i.test(key)) {
			delete (value as Record<string, unknown>)[key];
		} else if (links && typeof child === "string")
			(value as Record<string, unknown>)[key] = child.split(/[?#]/, 1)[0];
		else scrubLinks(child, links);
	}
}

function cursorFrom(next?: string) {
	if (!next) return;
	let url: URL;
	try {
		url = new URL(next, "https://api.atlassian.com/");
	} catch {
		malformed("Invalid search continuation.");
	}
	const cursor = url.searchParams.get("cursor");
	if (cursor && cursor.length <= 8192) return cursor;
}

function boundResponse(
	raw: SearchResponse,
	limit: number,
	content: ContentOptions | undefined,
): SearchResponse {
	const results = raw.results.slice(0, limit);
	let truncated = results.length < raw.results.length;
	for (const page of results) {
		if (!content) {
			delete page.body;
			continue;
		}
		const { value, truncated: shortened } = pageContent(page, content);
		if (content.format === "html") {
			// Preserve the original storage object and its provider metadata.
			if (value === undefined) delete page.body;
			else page.body.storage.value = value;
		} else if (value !== undefined) {
			page.body = { [content.format]: { value } };
		} else {
			delete page.body;
		}
		if (shortened) {
			page.contentTruncated = true;
			truncated = true;
		}
	}
	const response = {
		...raw,
		results,
		size: results.length,
		...(truncated ? { truncated: true } : {}),
	};
	if (fits(response)) return response;
	const compact: SearchResponse = {
		results: [],
		size: 0,
		truncated: true,
		...(raw.nextCursor && { nextCursor: raw.nextCursor }),
	};
	for (const page of results) {
		const item: SearchItem = {
			id: page.id,
			title: page.title,
			type: page.type,
			status: page.status,
			_links: { webui: page._links?.webui },
			body: page.body,
			contentTruncated: page.contentTruncated,
		};
		compact.results.push(item);
		compact.size = compact.results.length;
		if (!fits(compact) && item.body) {
			delete item.body;
			item.contentTruncated = true;
		}
		if (!fits(compact)) {
			compact.results.pop();
			compact.size = compact.results.length;
			if (!compact.size)
				throw new ConfluenceError(
					"size",
					"Even the first page metadata exceeds the output limit.",
				);
			break;
		}
	}
	return compact;
}

export const searchNode = flowNode({
	type: "search",
	name: "Search",
	key: "confluence.result",
	preview: "query",
	fields: [
		{
			key: "query",
			label: "Query",
			type: "cognigyText",
			params: { required: true },
		},
		spaceField(false),
		{
			key: "cursor",
			label: "Cursor",
			type: "cognigyText",
			description:
				"Optional. Use nextCursor from the previous result with the same query and filters.",
			params: { required: false },
		},
		...filterFields("id"),
		limitField(),
		...contentFields(true),
	],
	async run(client, config, report) {
		const keys = spaceKeys(config.spaceKeys, false);
		report.spaceKeys = keys;
		if (typeof config.query !== "string" || !config.query.trim())
			invalid("Query is required.");
		const limit = isSavedListing(config) ? undefined : limitOf(config);
		const content = contentOf(config, true);
		const cql = pageCql(keys, config, config.query);
		const params = new URLSearchParams({ cql });
		if (limit != null) params.set("limit", String(limit));
		if (
			config.cursor != null &&
			(typeof config.cursor !== "string" || config.cursor.length > 8192)
		)
			invalid("Invalid search cursor.");
		if (config.cursor?.trim()) params.set("cursor", config.cursor.trim());
		if (content) params.set("expand", "body.storage");
		const { data, link } = await client.get<SearchResponse>(
			"/wiki/rest/api/content/search",
			params,
		);
		if (!Array.isArray(data?.results))
			malformed("Expected a Confluence search results array.");
		const next = linkNext(data, link);
		const cursor = cursorFrom(next);
		delete data.nextCursor;
		scrubLinks(data);
		if (cursor) data.nextCursor = cursor;
		const result = boundResponse(data, limit ?? data.results.length, content);
		// Saved listings retain the provider's original envelope, including an
		// omitted size. Never return the unsanitized provider metadata.
		if (limit == null && data.size == null && !result.truncated)
			delete result.size;
		if (result.results.length < data.results.length) delete result.nextCursor;
		report.hasMore =
			!!next ||
			data.hasMore === true ||
			data.meta?.hasMore === true ||
			(data.totalSize ?? data.total ?? 0) > result.results.length ||
			result.results.length < data.results.length;
		report.truncated = !!result.truncated;
		report.resultCount = result.results.length;
		return result;
	},
});
