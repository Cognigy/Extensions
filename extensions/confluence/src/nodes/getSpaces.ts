import { malformed } from "../client";
import { type Links, listUnique } from "../pagination";
import { flowNode, limitField, limitOf, webLink } from "./common";

interface Space {
	id: string;
	key: string;
	name: string;
	_links?: Links;
}

export const getSpacesNode = flowNode({
	type: "getSpaces",
	name: "Get Spaces",
	key: "confluence.spaces",
	fields: [
		limitField(25),
		{
			key: "cursor",
			label: "Cursor",
			type: "cognigyText",
			description:
				"Optional. Use nextCursor from a previous Get Spaces result.",
			params: { required: false },
		},
	],
	async run(client, config, report) {
		const list = await listUnique<Space>(
			client,
			"/wiki/api/v2/spaces",
			new URLSearchParams(),
			{ limit: limitOf(config, 25), cursor: config.cursor?.trim() },
			(space) => {
				if (
					typeof space.key !== "string" ||
					!space.key ||
					typeof space.name !== "string"
				)
					malformed("Missing space key or name.");
			},
		);
		const results = list.rows.map(({ item, links }) => ({
			id: item.id,
			key: item.key,
			name: item.name,
			webLink: webLink(
				item._links,
				links,
				client.base,
				`/wiki/spaces/${encodeURIComponent(item.key)}/overview`,
			),
		}));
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
