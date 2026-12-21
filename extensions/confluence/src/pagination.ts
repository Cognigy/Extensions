import { type Client, ConfluenceError, malformed } from "./client";

export type Links = {
	next?: string;
	base?: string;
	self?: string;
	webui?: string;
};
export type ListResponse<T> = {
	results: T[];
	_links?: Links;
	size?: number;
	limit?: number;
	totalSize?: number;
	total?: number;
	hasMore?: boolean;
	meta?: { hasMore?: boolean };
};
type ListingOptions = {
	// Flow limit is the page count after deduplication. No cap for Knowledge.
	limit?: number;
	cursor?: string;
	complete?: boolean;
};
function incomplete(reason: string): never {
	throw new ConfluenceError(
		"pagination",
		`Incomplete Confluence listing. ${reason}`,
	);
}

export function linkNext(
	data: ListResponse<unknown>,
	link: string | null,
): string | undefined {
	if (
		data._links != null &&
		(typeof data._links !== "object" || Array.isArray(data._links))
	)
		incomplete("Invalid pagination metadata.");
	const next = data._links?.next;
	if (next != null && typeof next !== "string")
		incomplete("Invalid next link.");
	if (next) return next;
	const headerNext = link?.match(
		/<([^>]+)>\s*;[^,]*?\brel\s*=\s*"?next\b/i,
	)?.[1];
	if (!headerNext && link && /\brel\s*=\s*"?next\b/i.test(link))
		incomplete("Unusable next link header.");
	return headerNext;
}

function continuation(next: string, offsetAllowed: boolean): [string, string] {
	let link: URL;
	try {
		link = new URL(next, "https://api.atlassian.com/");
	} catch {
		incomplete("Invalid next link.");
	}
	const cursor = link.searchParams.get("cursor");
	if (cursor?.trim()) return ["cursor", cursor];
	const start = link.searchParams.get("start");
	if (offsetAllowed && start && /^\d+$/.test(start)) return ["start", start];
	incomplete("Next link has no usable cursor.");
}

export function validId(value: unknown): value is string {
	return typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
}

export interface Listing<T> {
	rows: { item: T; links?: Links }[];
	hasMore: boolean;
	nextCursor?: string;
}

// Preserve the original CQL, expansions, API path and Cloud ID across continuations.
export async function listUnique<T extends { id: string }>(
	client: Client,
	path: string,
	params: URLSearchParams,
	options: ListingOptions,
	validate: (item: T) => void,
	include?: (item: T) => boolean,
): Promise<Listing<T>> {
	return readInventory(client, path, params, options, validate, include);
}

async function readInventory<T extends { id: string }>(
	client: Client,
	path: string,
	params: URLSearchParams,
	options: ListingOptions,
	validate: (item: T) => void,
	include?: (item: T) => boolean,
	confirmation?: { expected: Set<string>; originalLimit: number },
): Promise<Listing<T>> {
	const query = new URLSearchParams(params);
	if (options.cursor) query.set("cursor", options.cursor);
	const seenCursors = new Set<string>();
	const seenIds = new Set<string>();
	const rows: Listing<T>["rows"] = [];
	const v1 = path.includes("/rest/api/");

	let total: number | undefined;
	let previousStart = 0;

	while (true) {
		if (options.limit !== undefined)
			query.set("limit", String(options.limit - rows.length));
		const position = query.has("cursor")
			? `cursor=${query.get("cursor")}`
			: `start=${query.get("start") ?? 0}`;

		seenCursors.add(position);
		const { data, link } = await client.get<ListResponse<T>>(path, query);
		if (!Array.isArray(data?.results))
			malformed("Expected a Confluence results array.");
		if (data.size != null && data.size !== data.results.length)
			incomplete("Unexpected batch size.");
		if (
			options.complete &&
			data.limit != null &&
			(!Number.isSafeInteger(data.limit) || data.limit < 1)
		)
			incomplete("Invalid batch limit.");
		if (
			options.complete &&
			((data.total != null &&
				data.totalSize != null &&
				data.total !== data.totalSize) ||
				(data.hasMore != null && typeof data.hasMore !== "boolean") ||
				(data.meta?.hasMore != null &&
					typeof data.meta.hasMore !== "boolean") ||
				(data.limit != null && data.limit < data.results.length))
		)
			incomplete("Conflicting listing metadata.");
		const declared = data.totalSize ?? data.total;
		if (declared != null) {
			if (
				!Number.isSafeInteger(declared) ||
				declared < 0 ||
				(total != null && total !== declared)
			)
				incomplete("Invalid or changing total.");
			total = declared;
		}

		const next = linkNext(data, link);
		if (
			options.complete &&
			next &&
			(data.hasMore === false || data.meta?.hasMore === false)
		)
			incomplete("Conflicting continuation information.");
		for (const item of data.results) {
			if (!validId(item?.id))
				malformed("Missing or invalid Confluence item ID.");
			validate(item);
			if (seenIds.has(item.id)) continue;
			seenIds.add(item.id);
			if (include && !include(item)) continue;
			if (options.limit != null && rows.length >= options.limit)
				return { rows, hasMore: true };
			rows.push({ item, links: data._links });
		}
		if (!next) {
			if (
				v1 &&
				options.limit === rows.length &&
				(data.hasMore === true ||
					data.meta?.hasMore === true ||
					(total != null && seenIds.size < total))
			)
				return { rows, hasMore: true };
			if (
				data.hasMore === true ||
				data.meta?.hasMore === true ||
				(!options.cursor && total != null && seenIds.size < total)
			)
				incomplete("Missing continuation.");
			if (options.complete) {
				const limit = data.limit ?? Number(query.get("limit"));
				if (
					confirmation &&
					(seenIds.size !== confirmation.expected.size ||
						[...seenIds].some((id) => !confirmation.expected.has(id)))
				)
					incomplete("Results changed while confirming the last batch.");
				if (total !== undefined && total !== seenIds.size)
					incomplete("Unexpected number of items.");
				if (
					total === undefined &&
					data.hasMore !== false &&
					data.meta?.hasMore !== false &&
					limit > 0 &&
					data.results.length >= limit
				) {
					// A full final batch may legitimately omit the next link. Confirm
					// the entire inventory once with another page size before cleanup.
					if (confirmation) {
						if (
							confirmation.originalLimit === limit ||
							data.results.length > limit
						)
							incomplete(
								"Unable to confirm the final batch at another page size.",
							);
					} else {
						const check = new URLSearchParams(params);
						check.set("limit", String(limit > 1 ? limit - 1 : 2));
						return readInventory(
							client,
							path,
							check,
							options,
							validate,
							include,
							{ expected: seenIds, originalLimit: limit },
						);
					}
				}
			}
			return { rows, hasMore: false };
		}
		const [key, value] = continuation(next, v1);
		if (seenCursors.has(`${key}=${value}`)) incomplete("Repeated cursor.");
		if (options.limit != null && rows.length === options.limit)
			return {
				rows,
				hasMore: true,
				nextCursor: key === "cursor" ? value : undefined,
			};
		if (key === "start") {
			if (Number(value) <= previousStart) incomplete("Offset did not advance.");
			previousStart = Number(value);
		}
		query.delete("start");
		query.delete("cursor");
		query.set(key, value);
	}
}
