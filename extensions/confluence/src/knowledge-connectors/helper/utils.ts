import { createHash } from "node:crypto";
import type { IKnowledge } from "@cognigy/extension-tools";
import { type Client, invalid, malformed } from "../../client";
import type { PageLabels } from "../../labels";
import { listUnique } from "../../pagination";
import type {
	ConfluenceGetPageBodyFormatStorageResponse,
	ConfluenceGetPageDescendantsResponse,
	ConfluenceGetPageResponse,
} from "../types";
import { MAX_SOURCE_CHUNKS } from "./chunkLimits";
import { ConfluenceDataParser } from "./confluenceParser";
import { type Selection, searchWithLabels } from "./labelSelection";
import { cloudSite } from "./space";
import { splitSection } from "./split";

export type ChunkContent = Pick<
	IKnowledge.CreateKnowledgeChunkParams,
	"text" | "data"
>;
type Descendant = ConfluenceGetPageDescendantsResponse["results"][number];
export interface Page {
	id: string;
	title: string;
	site?: string;
	spaceId?: string;
}
const MAX_CHUNK_SIZE = 2000;
const MAX_DEPTH = 5;
const MAX_LIMIT = 250;

export async function getPages(
	client: Client,
	url: URL,
	descendants: boolean,
	depth = MAX_DEPTH,
	selection?: Selection,
): Promise<Page[]> {
	if (!Number.isInteger(depth) || depth < 1 || depth > MAX_DEPTH)
		invalid("Maximum Depth must be an integer from 1 to 5.");
	const match = url.pathname.match(/\/(pages|folder|folders)\/(\d+)(?:\/|$)/);
	if (!match)
		invalid(
			"The original Confluence URL must contain a numeric page ID or folder ID.",
		);
	const isPage = match[1] === "pages";
	const id = match[2];
	const path = `/wiki/api/v2/${isPage ? "pages" : "folders"}/${id}`;
	const pages = new Map<string, Page>();
	if (isPage && !selection) {
		const { data } = await client.get<ConfluenceGetPageResponse>(path);
		if (data?.id !== id || typeof data.title !== "string" || !data.title.trim())
			malformed("Missing or mismatched parent page metadata.");
		pages.set(id, { id, title: data.title });
	}
	if (descendants || !isPage) {
		const params = new URLSearchParams({
			depth: String(depth),
			limit: String(MAX_LIMIT),
		});
		const list = await listUnique<Descendant>(
			client,
			`${path}/descendants`,
			params,
			{ complete: true },
			(item) => {
				if (typeof item.type !== "string" || !item.type.trim())
					malformed("Missing descendant type.");
				if (
					item.type === "page" &&
					(typeof item.title !== "string" || !item.title.trim())
				)
					malformed("Missing descendant page title.");
			},
		);
		for (const { item } of list.rows) {
			if (item.type === "page" && !pages.has(item.id))
				pages.set(item.id, { id: item.id, title: item.title });
		}
	}
	if (selection) {
		const ids = [...pages.keys()];
		if (isPage) ids.unshift(id);
		return searchWithLabels(client, selection, { ids });
	}
	return [...pages.values()];
}

export async function readPage(
	client: Client,
	page: Page,
	site: string | undefined,
	includeLabels: boolean,
) {
	const params = new URLSearchParams({ "body-format": "storage" });
	if (includeLabels) params.set("include-labels", "true");
	const { data } = await client.get<
		ConfluenceGetPageBodyFormatStorageResponse & { labels?: PageLabels }
	>(`/wiki/api/v2/pages/${page.id}`, params);
	const xhtml = data?.body?.storage?.value;
	const web = data?._links?.webui;
	// Recheck space inventory after the listing, before any text or attachment writes.
	if (
		data?.status !== "current" ||
		data.id !== page.id ||
		(page.spaceId && data.spaceId !== page.spaceId)
	)
		malformed("Page ID, space or current status changed during import.");
	if (typeof xhtml !== "string" || typeof web !== "string" || !web.trim())
		malformed(`Invalid page content or link for page ${page.id}.`);
	// A gateway is for API calls, never for end-user citations.
	const origin = site ?? page.site ?? cloudSite(data._links.base, web);
	if (!origin)
		invalid(
			"Missing site URL. Supply the original Confluence site in Confluence URL.",
		);
	const path = new URL(web, origin).pathname;
	const query = path.endsWith("/viewpage.action") ? `?pageId=${page.id}` : "";
	const url =
		origin +
		(path.startsWith("/wiki/") ? path : `/wiki/${path.replace(/^\/+/, "")}`) +
		query;
	return { xhtml, url, labels: data.labels };
}

export async function getPageChunks(
	page: Page,
	{ xhtml, url }: { xhtml: string; url: string },
): Promise<ChunkContent[]> {
	const headings = new ConfluenceDataParser(xhtml, page.title, 2).parse();
	const result: ChunkContent[] = [];
	for (const heading of headings) {
		const title = `${page.title}\n${heading.hierarchy}`;
		const chunkSize = MAX_CHUNK_SIZE - title.length - 1;
		if (chunkSize < 1)
			malformed(`Heading exceeds the maximum chunk size on page ${page.id}.`);
		const chunks = splitSection(
			heading.content,
			chunkSize,
			MAX_SOURCE_CHUNKS - result.length,
		);
		for (const chunk of chunks) {
			result.push({
				text: `${title}\n${chunk.trim()}`,
				data: { heading: heading.title, url },
			});
		}
	}
	return result;
}

export function calculateContentHash(
	chunks: ChunkContent[],
	name: string,
	tags: string[],
): string {
	// Hash structured records so different chunk boundaries, citations or tags are detected.
	const hash = createHash("sha256");
	hash.update(JSON.stringify([name, [...tags].sort()]));
	for (const chunk of chunks)
		hash.update(JSON.stringify([chunk.text, chunk.data]));
	return hash.digest("hex");
}
