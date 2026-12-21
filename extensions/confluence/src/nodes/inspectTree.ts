import { invalid, malformed, parseHttps } from "../client";
import { listUnique } from "../pagination";
import { flowNode, limitField, limitOf } from "./common";

type Entry = {
	id: string;
	title: string;
	type?: string;
	parentId?: string;
	parentType?: string;
	depth?: number;
};

// Inspect the same tree as the connector without reading bodies or indexing content.
export const inspectTreeNode = flowNode({
	type: "inspectTree",
	name: "Inspect Tree",
	key: "confluence.tree",
	preview: "page",
	fields: [
		{
			key: "page",
			label: "Space ID or Page/Folder URL",
			type: "cognigyText",
			params: { required: true },
			description:
				"Enter a numeric space ID to list pages and their parents, or a full page or folder URL to list descendants up to five levels deep.",
		},
		limitField(100),
		{
			key: "cursor",
			label: "Cursor",
			type: "cognigyText",
			params: { required: false },
			description:
				"Optional. Use nextCursor from a previous Inspect Tree result.",
		},
	],
	async run(client, config, report) {
		const ref = String(config.page ?? "").trim();
		const space = /^\d+$/.test(ref);
		const params = new URLSearchParams();
		let path: string;
		if (space) {
			path = `/wiki/api/v2/spaces/${ref}/pages`;
		} else {
			const match = parseHttps(ref).pathname.match(
				/\/(pages|folders?)\/(\d+)(?:\/|$)/,
			);
			if (!match) invalid("Enter a space ID or a page or folder URL.");
			const type = match[1] === "pages" ? "pages" : "folders";
			path = `/wiki/api/v2/${type}/${match[2]}/descendants`;
			params.set("depth", "5");
		}
		const list = await listUnique<Entry>(
			client,
			path,
			params,
			{ limit: limitOf(config, 100), cursor: config.cursor?.trim() },
			(item) => {
				if (typeof item.title !== "string" || (!space && !item.type))
					malformed("Missing tree item title or type.");
			},
		);
		const results = list.rows.map(({ item }) => ({
			id: item.id,
			title: item.title,
			type: space ? "page" : item.type,
			parentId: item.parentId,
			parentType: item.parentType,
			depth: item.depth,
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
