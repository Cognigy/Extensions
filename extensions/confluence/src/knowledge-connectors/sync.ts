import type { IKnowledge } from "@cognigy/extension-tools";
import { asError, type Client, malformed } from "../client";
import { pageLabels, sourceTagsWithLabels } from "../labels";
import { downloadPdf, listPdfs } from "./helper/attachments";
import {
	ChunkReport,
	MAX_SOURCE_CHUNKS,
	SourceChunkLimitError,
} from "./helper/chunkLimits";
import { type Selection, searchWithLabels } from "./helper/labelSelection";
import { pdfChunks, pdfSource } from "./helper/pdf";
import { INCOMPLETE, markIncomplete, planSource } from "./helper/recovery";
import {
	type ChunkContent,
	calculateContentHash,
	getPageChunks,
	type Page,
	readPage,
} from "./helper/utils";

interface SyncOptions {
	client: Client;
	selection?: Selection;
	spaceKey?: string;
	pages: Page[];
	site?: string;
	syncLabels: boolean;
	includePdfs: boolean;
	configuredTags: string[];
	api: IKnowledge.KnowledgeApi;
	currentSources: IKnowledge.KnowledgeSource[];
}

export async function syncPages({
	client,
	selection,
	spaceKey,
	pages,
	site,
	syncLabels,
	includePdfs,
	configuredTags,
	api,
	currentSources,
}: SyncOptions) {
	const updated = new Set<string>();
	const previous = new Map(
		currentSources.map((s) => [s.externalIdentifier, s]),
	);
	let unmarked = 0;
	const counts = { written: 0, unchanged: 0, empty: 0, failed: 0 };
	const pdfs = { written: 0, unchanged: 0, failed: 0 };
	const errors: string[] = [];
	const textless = new Set<string>();
	const report = new ChunkReport();

	function recordError(target: string, stage: string, error: unknown) {
		if (errors.length >= 8) return;
		if (error instanceof SourceChunkLimitError) {
			errors.push(
				`${target} exceeds ${MAX_SOURCE_CHUNKS} chunks per source. Split the document before resyncing`,
			);
			return;
		}
		const { category, httpStatus } = asError(error);
		const reason = httpStatus
			? ` HTTP ${httpStatus}`
			: category === "unexpected"
				? ""
				: ` (${category})`;
		errors.push(`${target} ${stage} failed${reason}`);
	}

	// A rejected write may already have reached Cognigy. Never replay a chunk in the same run.
	async function write(
		id: string,
		name: string,
		chunks: ChunkContent[],
		tags: string[],
		target: string,
		stats: typeof pdfs,
	) {
		let stage = "source write";
		let writingChunks: IKnowledge.UpsertKnowledgeSourceParams | undefined;
		try {
			if (chunks.length > MAX_SOURCE_CHUNKS) throw new SourceChunkLimitError();
			report.prepared += chunks.length;
			const { source, rebuild } = planSource(
				{
					name,
					description: `Data from ${name}`,
					tags,
					chunkCount: chunks.length,
					externalIdentifier: id,
					// Synced labels are sent with every upsert, independently of page content.
					contentHashOrTimestamp: calculateContentHash(
						chunks,
						name,
						configuredTags,
					),
				},
				previous.get(id),
			);
			if (rebuild) stage = "incomplete source rebuild";
			// Persist the pending marker in the very first write. A timeout can
			// happen after the platform has already committed the declared count.
			const before = previous.get(id);
			const staged =
				rebuild ||
				before?.contentHashOrTimestamp !== source.contentHashOrTimestamp ||
				before?.chunkCount !== source.chunkCount;
			const result = await api.upsertKnowledgeSource(
				staged ? { ...source, description: INCOMPLETE } : source,
			);
			if (result === null) {
				if (rebuild) {
					// Never certify a known incomplete source as unchanged.
					malformed("Cognigy declined a required source rebuild.");
				}
			} else {
				if (!result?.knowledgeSourceId)
					malformed("Missing Knowledge Source ID.");
				if (!staged) {
					// The platform requested chunks for a source the inventory showed
					// as unchanged. Recover via a fresh inventory on the next run.
					if (!(await markIncomplete(api, source))) unmarked++;
					malformed("Source changed during metadata update.");
				}
				writingChunks = source;
				for (const [index, chunk] of chunks.entries()) {
					stage = `chunk ${index + 1}/${chunks.length} (${chunk.text.length} chars) write`;
					await api.createKnowledgeChunk({
						knowledgeSourceId: result.knowledgeSourceId,
						...chunk,
					});
					report.acknowledged++;
				}
				writingChunks = undefined;
			}
			// An unchanged digest and count update only metadata. A new source
			// here signals concurrent changes, so never claim success in that case.
			if (staged) {
				stage = "completion confirmation";
				const done = await api.upsertKnowledgeSource(source);
				if (done !== null) {
					if (!(await markIncomplete(api, source))) unmarked++;
					malformed("Source changed during completion.");
				}
			}
			if (result === null) {
				stats.unchanged++;
				report.unchanged += chunks.length;
			} else stats.written++;
			updated.add(id);
		} catch (error) {
			stats.failed++;
			report.writeFailed(error, !!writingChunks);
			if (writingChunks && !(await markIncomplete(api, writingChunks)))
				unmarked++;
			recordError(target, stage, error);
		}
	}

	// Re-apply the same CQL in Confluence after reading content. This only
	// checks membership of the returned IDs, never the labels in the client.
	async function verifySelection(page: Page) {
		if (!selection) return;
		const matches = await searchWithLabels(client, selection, {
			ids: [page.id],
			spaceKey,
			spaceId: page.spaceId,
		});
		if (matches.length !== 1 || matches[0].id !== page.id)
			malformed("The Confluence selection changed during synchronization.");
	}

	// Validate the full inventory before this function. Bound parallel reads and
	// process writes and PDF documents one at a time to limit peak memory.
	const batchSize = 3;
	for (let start = 0; start < pages.length; start += batchSize) {
		const batch = pages.slice(start, start + batchSize);
		const results = await Promise.allSettled(
			batch.map((page) => readPage(client, page, site, syncLabels)),
		);
		for (const [position, page] of batch.entries()) {
			const target = `page ${page.id.slice(0, 64)}`;
			let stage = "read/parse";
			const read = results[position];
			let tags = configuredTags;
			if (read.status === "rejected") {
				counts.failed++;
				recordError(target, stage, read.reason);
				continue;
			}
			if (syncLabels) {
				try {
					stage = "label retrieval";
					const labels = await pageLabels(client, page.id, read.value.labels);
					stage = "label conversion (valid tag required, maximum 50 tags)";
					tags = sourceTagsWithLabels(configuredTags, labels);
				} catch (error) {
					// Never publish a PDF without its parent's intended tags.
					counts.failed++;
					recordError(target, stage, error);
					continue;
				}
			}
			try {
				stage = "read/parse";
				const chunks = await getPageChunks(page, read.value);
				stage = "selection recheck";
				await verifySelection(page);
				if (chunks.length) {
					await write(page.id, page.title, chunks, tags, target, counts);
				} else if (previous.has(page.id)) {
					stage = "previously imported page now empty";
					malformed("Missing content.");
				} else counts.empty++;
			} catch (error) {
				counts.failed++;
				recordError(target, stage, error);
				if (stage === "selection recheck") continue;
			}

			// A page consisting solely of view-file macros has no text of its own.
			// Its attachments are independent sources, including when a sibling fails.
			if (!includePdfs) continue;
			try {
				const files = await listPdfs(client, page.id);
				for (const file of files) {
					const fileTarget = `${target} PDF ${file.id.slice(0, 64)}`;
					const { name, externalIdentifier } = pdfSource(
						page,
						file,
						read.value.url,
					);
					let fileStage = "download";
					try {
						const bytes = await downloadPdf(client, page.id, file);
						fileStage = "text extraction";
						const chunks = await pdfChunks(bytes, page, file, read.value.url);
						fileStage = "selection recheck";
						await verifySelection(page);
						await write(
							externalIdentifier,
							name,
							chunks,
							tags,
							fileTarget,
							pdfs,
						);
					} catch (error) {
						if (asError(error).category === "pdf_no_text") {
							// Only a fully parsed file proves that its former text is obsolete.
							// Defer removal until all other work has succeeded.
							try {
								await verifySelection(page);
								textless.add(externalIdentifier);
							} catch (checkError) {
								pdfs.failed++;
								recordError(fileTarget, "selection recheck", checkError);
							}
							continue;
						}
						pdfs.failed++;
						recordError(fileTarget, fileStage, error);
					}
				}
			} catch (error) {
				pdfs.failed++;
				recordError(target, "attachment list", error);
			}
		}
	}
	let warning = "";
	if (textless.size) {
		const examples = Array.from(textless).slice(0, 5).join(", ");
		warning = `Skipped ${textless.size} PDF(s) without extractable text (pdf_no_text). OCR is unavailable. Old copies are removed only after a successful import. Examples: ${examples}.`;
		// The connector SDK has no warning return type. Never log names or URLs.
		console.warn(warning);
	}
	const failed = counts.failed + pdfs.failed;
	if (failed) {
		const recovery = unmarked
			? ` Recovery marker could not be saved for ${unmarked} source(s). Verify partial sources manually.`
			: "";
		const omitted =
			failed > errors.length ? ` and ${failed - errors.length} more` : "";
		const pdfInfo = includePdfs
			? ` PDFs had ${pdfs.written} written, ${pdfs.unchanged} unchanged, ${pdfs.failed} errors.`
			: "";
		throw new Error(
			`Confluence import incomplete. ${pages.length} pages, ${counts.written} written, ${counts.unchanged} unchanged, ${counts.empty} empty, ${counts.failed} failed.${pdfInfo}${report.summary()}${recovery} Cleanup skipped. ${errors.join(", ")}${omitted}.${warning ? ` ${warning}` : ""}`,
		);
	}
	if (!updated.size && !textless.size && currentSources.length)
		malformed(
			"Empty Confluence import. Check access and source selection. No sources removed.",
		);
	let removed = 0;
	for (const source of currentSources) {
		if (
			!source.externalIdentifier ||
			updated.has(source.externalIdentifier) ||
			(!updated.size && !textless.has(source.externalIdentifier))
		)
			continue;
		try {
			await api.deleteKnowledgeSource({
				knowledgeSourceId: source.knowledgeSourceId,
			});
			removed++;
		} catch {
			throw new Error(
				`Source cleanup interrupted after ${removed} confirmed removals. Check the source list before retrying.`,
			);
		}
	}
}
