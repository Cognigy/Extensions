import { type Client, ConfluenceError, invalid, malformed } from "../client";
import { listUnique } from "../pagination";
import { flowNode, limitField, limitOf } from "./common";
import { pageReference } from "./getPage";

export interface PageItem {
	id: string;
	title: string;
	status?: string;
}

interface PageListSpec<T extends PageItem> {
	type: string;
	name: string;
	key: string;
	description: string;
	route: "direct-children" | "attachments";
	include?: (item: T) => boolean;
	metadata: (item: T, pageId: string, origin: string) => object;
}

// For gateway requests the Cloud API host is not a browser destination.
// Prefer the actual site's origin, then a verified site from the page URL.
function siteOrigin(client: Client, base?: string, site?: string): string {
	if (!client.gateway) return new URL(client.base).origin;
	if (
		typeof base === "string" &&
		/^https:\/\/[a-z0-9-]+\.atlassian\.net(?:\/|$)/i.test(base)
	)
		return new URL(base).origin;
	return site ?? "";
}

export function pageListing<T extends PageItem>(spec: PageListSpec<T>) {
	return flowNode({
		type: spec.type,
		name: spec.name,
		key: spec.key,
		preview: "page",
		fields: [
			{
				key: "page",
				label: "Page ID or URL",
				type: "cognigyText",
				description: `Enter a numeric ID or full Confluence page URL. ${spec.description}`,
				params: { required: true },
			},
			limitField(25),
			{
				key: "cursor",
				label: "Cursor",
				type: "cognigyText",
				description: `Optional. Use nextCursor from a previous ${spec.name} result for the same page.`,
				params: { required: false },
			},
		],
		async run(client, config, report) {
			const { id, site } = pageReference(config.page);
			if (config.cursor != null && typeof config.cursor !== "string")
				invalid("Cursor must be text.");
			const list = await listUnique<T>(
				client,
				`/wiki/api/v2/pages/${id}/${spec.route}`,
				new URLSearchParams(),
				{ limit: limitOf(config, 25), cursor: config.cursor?.trim() },
				(item) => {
					if (
						typeof item.title !== "string" ||
						(item.status != null && typeof item.status !== "string")
					)
						malformed("Invalid item title or status.");
				},
				spec.include,
			);
			if (list.hasMore && !list.nextCursor)
				throw new ConfluenceError("pagination", "Missing continuation cursor.");
			const results = list.rows.map(({ item, links }) =>
				spec.metadata(item, id, siteOrigin(client, links?.base, site)),
			);
			report.resultCount = results.length;
			report.hasMore = list.hasMore;
			return {
				results,
				size: results.length,
				hasMore: list.hasMore,
				nextCursor: list.nextCursor ?? null,
			};
		},
	});
}
