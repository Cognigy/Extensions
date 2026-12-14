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
type SearchResponse = ListResponse<SearchItem> & { truncated?: boolean };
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
			if (value === undefined) continue;
			page.body.storage.value = value;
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
	const compact: SearchResponse = { results: [], size: 0, truncated: true };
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
		if (content) params.set("expand", "body.storage");
		const { data, link } = await client.get<SearchResponse>(
			"/wiki/rest/api/content/search",
			params,
		);
		if (!Array.isArray(data?.results))
			malformed("Expected a Confluence search results array.");
		// Preserve the full legacy provider envelope whenever it fits.
		const result =
			limit == null && fits(data)
				? data
				: boundResponse(data, limit ?? data.results.length, content);
		report.hasMore =
			!!linkNext(data, link) ||
			data.hasMore === true ||
			data.meta?.hasMore === true ||
			(data.totalSize ?? data.total ?? 0) > result.results.length ||
			result.results.length < data.results.length;
		report.truncated = !!result.truncated;
		report.resultCount = result.results.length;
		return result;
	},
});
