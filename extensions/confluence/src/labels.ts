import { type Client, malformed } from "./client";
import { type ListResponse, listUnique } from "./pagination";

type Label = { id: string; name: string; prefix: string };
export type PageLabels = ListResponse<Label>;

export function validLabelName(value: string): boolean {
	return /^[\p{L}\p{M}\p{N}_.:-]+$/u.test(value);
}

function validate(label: Label) {
	if (
		typeof label?.name !== "string" ||
		!label.name.trim() ||
		typeof label.prefix !== "string" ||
		!label.prefix.trim()
	)
		malformed("Invalid page label.");
}

// Exclude personal and system labels. If the expansion is incomplete, start the
// labels endpoint at the first page so an expansion cursor cannot omit labels.
export async function pageLabels(
	client: Client,
	id: string,
	inline?: PageLabels,
): Promise<string[]> {
	let labels: Label[];
	if (
		inline?.meta?.hasMore === false &&
		!inline?._links?.next &&
		inline.hasMore !== true &&
		Array.isArray(inline.results) &&
		(inline.totalSize ?? inline.total ?? inline.results.length) ===
			inline.results.length &&
		(inline.size ?? inline.results.length) === inline.results.length
	) {
		labels = inline.results;
		for (const label of labels) validate(label);
	} else {
		const list = await listUnique<Label>(
			client,
			`/wiki/api/v2/pages/${id}/labels`,
			new URLSearchParams({ prefix: "global", limit: "250" }),
			{ complete: true },
			validate,
		);
		labels = list.rows.map(({ item }) => item);
	}
	return [
		...new Set(
			labels.filter((l) => l.prefix === "global").map((l) => l.name.trim()),
		),
	].sort();
}

// Normalization applies to imported labels only. Existing connector tags remain intact.
export function sourceTagsWithLabels(
	configured: string[],
	labels: string[],
): string[] {
	const unique = new Set(configured);
	for (const label of labels) {
		const tag = label
			.toLowerCase()
			.normalize("NFKD")
			.replace(/\p{M}/gu, "")
			.replace(/[^a-z0-9_-]+/g, "-")
			.replace(/^-+|-+$/g, "");
		if (!tag) malformed("Label has no usable tag characters.");
		unique.add(tag);
	}
	if (unique.size > 50) malformed("Source tag limit exceeded.");
	return [...unique];
}
