import { ConfluenceError, malformed } from "../client";
import { type Links, listUnique } from "../pagination";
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
	webLink,
} from "./common";
import { pageContent } from "./pageContent";

export interface Page {
	id: string;
	title: string;
	status?: string;
	type?: string;
	spaceId?: string;
	space?: { key?: string };
	body?: { storage?: { value: string } };
	_links?: Links;
}
export interface PageResult {
	id: string;
	title: string;
	status?: string;
	type: string;
	webLink: string;
	spaceId?: string;
	htmlBody?: string;
	textBody?: string;
	markdownBody?: string;
	contentTruncated?: boolean;
}

const bodyKeys = {
	html: "htmlBody",
	plainText: "textBody",
	markdown: "markdownBody",
} as const;

export function omitContent(page: PageResult): void {
	delete page.htmlBody;
	delete page.textBody;
	delete page.markdownBody;
	page.contentTruncated = true;
}

export function asPage(
	page: Page,
	links: Links | undefined,
	origin: string,
	space: string | undefined,
	content: ContentOptions | undefined,
): PageResult {
	const key = page.space?.key || space;
	const fallback = key
		? `/wiki/spaces/${encodeURIComponent(key)}/pages/${page.id}`
		: `/wiki/pages/viewpage.action?pageId=${page.id}`;
	const item: PageResult = {
		id: page.id,
		type: page.type || "page",
		status: page.status,
		title: page.title,
		webLink: webLink(page._links, links, origin, fallback),
	};
	if (content) {
		const { value, truncated } = pageContent(page, content);
		if (value !== undefined) item[bodyKeys[content.format]] = value;
		if (truncated) item.contentTruncated = true;
	}
	return item;
}

export const getAllPagesNode = flowNode({
	type: "getAllPages",
	name: "Get All Pages",
	key: "confluence.pages",
	preview: "space",
	fields: [
		spaceField(true),
		...filterFields("id"),
		limitField(),
		...contentFields(true),
	],
	async run(client, config, report) {
		const keys = spaceKeys(config.space, true);
		report.spaceKeys = keys;
		const content = contentOf(config, true);
		// 6.0 used the content endpoint for one space. Follow continuations
		// safely instead of requesting an unbounded page in one response.
		const saved = keys.length === 1 && isSavedListing(config);
		const params = new URLSearchParams(
			saved
				? { type: "page", spacekey: keys[0], start: "0" }
				: { cql: pageCql(keys, config) },
		);
		if (content) params.set("expand", "body.storage");
		const list = await listUnique<Page>(
			client,
			saved ? "/wiki/rest/api/content" : "/wiki/rest/api/content/search",
			params,
			{ limit: saved ? 100 : limitOf(config) },
			(page) => {
				if (typeof page.title !== "string") malformed("Missing page title.");
			},
		);
		const result: PageResult[] = [];
		report.hasMore = list.hasMore;
		for (const { item, links } of list.rows) {
			const page = asPage(
				item,
				links,
				client.base,
				keys.length === 1 ? keys[0] : undefined,
				content,
			);
			if (saved && !client.gateway)
				page.webLink = new URL(
					"/wiki/spaces/" + encodeURIComponent(keys[0]) + "/pages/" + page.id,
					client.base,
				).href;
			result.push(page);
			if (content && !fits(result)) omitContent(page);
			if (page.contentTruncated) report.truncated = true;
			if (!fits(result)) {
				result.pop();
				if (!result.length)
					throw new ConfluenceError(
						"size",
						"Even the first page metadata exceeds the output limit.",
					);
				report.truncated = true;
				report.hasMore = true;
				break;
			}
		}
		report.resultCount = result.length;
		return result;
	},
});
