import { type Client, invalid, malformed } from "../../client";
import { type Links, listUnique } from "../../pagination";
import { type Selection, searchWithLabels } from "./labelSelection";

interface Space {
	id: string;
	key: string;
	_links?: Links;
}

interface SpacePage {
	id: string;
	title: string;
	spaceId?: string;
	status?: string;
	type?: string;
	_links?: Links;
}

// Citation metadata only. API requests always use the configured Client.
export function cloudSite(
	...links: (string | undefined)[]
): string | undefined {
	for (const link of links) {
		if (typeof link !== "string") continue;
		const origin = link.match(
			/^(https:\/\/[a-z0-9-]+\.atlassian\.net)(?:\/|$)/i,
		);
		if (origin) return origin[1].toLowerCase();
	}
}

export async function getSpacePages(
	client: Client,
	spaceKey: string,
	selection?: Selection,
): Promise<{ id: string; title: string; spaceId: string; site?: string }[]> {
	const key = typeof spaceKey === "string" ? spaceKey.trim() : "";
	// Allow imported keys and personal spaces prefixed with a tilde.
	if (
		key.length > 255 ||
		!/^(?:[a-zA-Z0-9_-]+|~[a-zA-Z0-9][a-zA-Z0-9_.:@-]*)$/.test(key)
	)
		invalid("Enter one Confluence Space Key, for example HR.");

	const spaces = await listUnique<Space>(
		client,
		"/wiki/api/v2/spaces",
		new URLSearchParams({ keys: key }),
		{ complete: true },
		(space) => {
			if (
				!/^\d+$/.test(space.id) ||
				typeof space.key !== "string" ||
				space.key.toLowerCase() !== key.toLowerCase()
			)
				malformed(
					"Confluence returned a missing or mismatched space ID or key.",
				);
		},
	);
	if (!spaces.rows.length)
		invalid("No accessible space found. Check the Space Key and permissions.");
	if (spaces.rows.length !== 1)
		malformed("The Space Key matched more than one Confluence space.");

	const { item: space, links } = spaces.rows[0];
	const spaceId = space.id;
	let site = cloudSite(links?.base, space._links?.base, space._links?.webui);
	if (selection) {
		const matches = await searchWithLabels(client, selection, {
			spaceKey: key,
			spaceId,
		});
		return matches.map(({ id, title }) =>
			site ? { id, title, spaceId, site } : { id, title, spaceId },
		);
	}
	// Confluence includes archived pages by default. Keep the current filter
	// across every cursor and finish validating the inventory before returning.
	const pages = await listUnique<SpacePage>(
		client,
		`/wiki/api/v2/spaces/${spaceId}/pages`,
		new URLSearchParams({ depth: "all", status: "current", limit: "250" }),
		{ complete: true },
		(page) => {
			if (
				!/^\d+$/.test(page.id) ||
				typeof page.title !== "string" ||
				!page.title.trim()
			)
				malformed("Invalid page ID or title in the Confluence space.");
			if (
				(page.spaceId !== undefined && page.spaceId !== spaceId) ||
				(page.status !== undefined && page.status !== "current") ||
				(page.type !== undefined && page.type !== "page")
			)
				malformed(
					"Expected only current pages from the selected Confluence space.",
				);
		},
	);
	if (!pages.rows.length)
		malformed(
			"No current pages visible in this space. Check page permissions.",
		);

	for (const row of pages.rows) {
		if (site) break;
		site = cloudSite(
			row.links?.base,
			row.item._links?.base,
			row.item._links?.webui,
		);
	}
	return pages.rows.map(({ item: { id, title } }) =>
		site ? { id, title, spaceId, site } : { id, title, spaceId },
	);
}
