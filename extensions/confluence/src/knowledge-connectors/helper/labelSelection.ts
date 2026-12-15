import { type Client, invalid, malformed } from "../../client";
import { validLabelName } from "../../labels";
import { listUnique } from "../../pagination";
import type { Page } from "./utils";

const path = "/wiki/rest/api/content/search";
// Leave room for the continuation cursor. Keep both label predicates in every request.
const maxInitialUrl = 6000;
const maxIds = 50;

function names(value: unknown, field: string): string[] {
	if (value == null) return [];
	if (!Array.isArray(value)) invalid(`${field} requires a list of labels.`);
	const unique = new Set<string>();
	for (const entry of value) {
		if (typeof entry !== "string" || !validLabelName(entry.trim()))
			invalid(`Enter one valid Confluence label per item in ${field}.`);
		unique.add(entry.trim().toLowerCase());
	}
	return [...unique];
}

export function labelSelection(include: unknown, exclude: unknown) {
	const allow = names(include, "Include Labels");
	const deny = names(exclude, "Exclude Labels");
	if (!allow.length && !deny.length) return undefined;
	return { allow, deny };
}

export type Selection = NonNullable<ReturnType<typeof labelSelection>>;
type Scope =
	| { spaceKey: string; spaceId: string }
	| { ids: string[]; spaceKey?: string; spaceId?: string };
type Match = Page & {
	type?: string;
	status?: string;
	space?: { key?: string; id?: string | number };
};

function sameSpace(value: unknown, expected: string) {
	if (typeof value === "number")
		return (
			Number.isSafeInteger(value) && value >= 0 && String(value) === expected
		);
	return typeof value === "string" && /^\d+$/.test(value) && value === expected;
}

// The v1 search endpoint may return a numeric space.id, while v2 uses text.
function validateSpace(item: Match, scope: Scope) {
	if (!scope.spaceId) return;
	for (const id of [item.spaceId, item.space?.id]) {
		if (id !== undefined && !sameSpace(id, scope.spaceId))
			malformed("Confluence returned a page from a different space.");
	}
	const key = item.space?.key;
	if (
		scope.spaceKey &&
		key !== undefined &&
		(typeof key !== "string" ||
			key.toLowerCase() !== scope.spaceKey.toLowerCase())
	)
		malformed("Confluence returned a page from a different space.");
}

function predicate(labels: string[], operator: "IN" | "NOT IN") {
	return labels.length
		? ` AND label ${operator} (${labels.map((name) => JSON.stringify(name)).join(", ")})`
		: "";
}

export async function searchWithLabels(
	client: Client,
	selection: Selection,
	scope: Scope,
): Promise<Page[]> {
	const conditions =
		predicate(selection.allow, "IN") + predicate(selection.deny, "NOT IN");
	const pages = new Map<string, Page>();
	const params = (selector: string) =>
		new URLSearchParams({
			cql: `type = page AND ${selector}${conditions} ORDER BY id ASC`,
			limit: "100",
		});
	const fits = (query: URLSearchParams) =>
		client.base.length + path.length + 1 + query.toString().length <=
		maxInitialUrl;

	async function read(query: URLSearchParams, candidates?: Set<string>) {
		if (!fits(query))
			invalid("Confluence search URL is too long. Use fewer labels.");
		const list = await listUnique<Match>(
			client,
			path,
			query,
			{ complete: true },
			(item) => {
				if (
					!/^\d+$/.test(item.id) ||
					typeof item.title !== "string" ||
					!item.title.trim() ||
					(item.type !== undefined && item.type !== "page") ||
					(item.status !== undefined && item.status !== "current") ||
					(candidates && !candidates.has(item.id))
				)
					malformed("Unexpected page in filtered Confluence results.");
				validateSpace(item, scope);
			},
		);
		for (const {
			item: { id, title },
		} of list.rows)
			pages.set(
				id,
				scope.spaceId ? { id, title, spaceId: scope.spaceId } : { id, title },
			);
	}

	if (!("ids" in scope)) {
		await read(params(`space = ${JSON.stringify(scope.spaceKey)}`));
	} else {
		const ids = [...new Set(scope.ids)];
		if (ids.some((id) => typeof id !== "string" || !/^\d+$/.test(id)))
			malformed("Invalid page ID in the Confluence tree.");
		const byId = (batch: string[]) => {
			const idFilter =
				batch.length === 1 ? `id = ${batch[0]}` : `id IN (${batch.join(",")})`;
			return params(
				scope.spaceKey
					? `space = ${JSON.stringify(scope.spaceKey)} AND ${idFilter}`
					: idFilter,
			);
		};
		for (let i = 0; i < ids.length; ) {
			const batch = ids.slice(i, i + maxIds);
			while (batch.length > 1 && !fits(byId(batch))) batch.pop();
			await read(byId(batch), new Set(batch));
			i += batch.length;
		}
	}
	return [...pages.values()];
}
