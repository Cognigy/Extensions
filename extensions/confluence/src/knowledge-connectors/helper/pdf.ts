import { ConfluenceError } from "../../client";
import type { PdfAttachment } from "./attachments";
import { MAX_SOURCE_CHUNKS, SourceChunkLimitError } from "./chunkLimits";
import type { ChunkContent, Page } from "./utils";

const MAX_PAGES = 500;

function limit(message: string): never {
	throw new ConfluenceError("size", message);
}

// Use the original site for citations, never a temporary signed media URL.
export function pdfSource(page: Page, file: PdfAttachment, pageUrl: string) {
	const number = file.id.replace(/^att/, "");
	const externalIdentifier = `pdf:${page.id}:${number}`;
	const name = `${Array.from(file.title).slice(0, 130).join("")} [${page.id}-${number}]`;
	const url = new URL(pageUrl);
	url.hash = "";
	url.searchParams.set("preview", `/${page.id}/${number}/${file.title}`);
	return { name, externalIdentifier, url: url.href };
}

function splitText(text: string, capacity: number): string[] {
	const parts: string[] = [];
	let rest = text.trim();
	while (rest.length > capacity) {
		let end = rest.lastIndexOf("\n", capacity);
		if (end < capacity / 2) end = rest.lastIndexOf(" ", capacity);
		if (end < capacity / 2) end = capacity;
		const last = rest.charCodeAt(end - 1);
		if (last >= 0xd800 && last <= 0xdbff) end--;
		parts.push(rest.slice(0, end).trimEnd());
		if (parts.length >= MAX_SOURCE_CHUNKS) throw new SourceChunkLimitError();
		rest = rest.slice(end).trimStart();
	}
	if (rest) parts.push(rest);
	return parts;
}

export async function pdfChunks(
	bytes: Uint8Array,
	page: Page,
	file: PdfAttachment,
	pageUrl: string,
): Promise<ChunkContent[]> {
	const { url } = pdfSource(page, file, pageUrl);
	if ([url, pageUrl, file.title].some((v) => v.length > 1000))
		limit("PDF metadata exceeds the maximum length.");
	const result: ChunkContent[] = [];
	// No file system, external parser or renderer. Load the serverless build
	// only when a PDF actually needs to be indexed.
	const { getDocumentProxy } = await import("unpdf");
	const deadline = Date.now() + 30000;
	const withinBudget = () => {
		if (Date.now() > deadline)
			throw new ConfluenceError("timeout", "PDF extraction timed out.");
	};
	try {
		const pdf = await getDocumentProxy(bytes, {
			verbosity: 0,
			enableXfa: false,
			useWasm: false,
			disableFontFace: true,
			useWorkerFetch: false,
			stopAtErrors: true,
		});
		try {
			withinBudget();
			if (!Number.isSafeInteger(pdf.numPages) || pdf.numPages < 1)
				throw new ConfluenceError("pdf_invalid", "Missing PDF pages.");
			if (pdf.numPages > MAX_PAGES) limit("PDF exceeds the page limit.");
			for (let n = 1; n <= pdf.numPages; n++) {
				withinBudget();
				const sheet = await pdf.getPage(n);
				const reader = sheet.streamTextContent().getReader();
				const fragments: string[] = [];
				let length = 0;
				try {
					while (true) {
						const { value, done } = await reader.read();
						withinBudget();
						if (done) break;
						for (const item of value.items) {
							if (!("str" in item)) continue;
							length += item.str.length + 1;
							if (length > 2_000_000 || fragments.length >= 100000)
								limit("PDF page exceeds extraction limits.");
							fragments.push(item.str + (item.hasEOL ? "\n" : ""));
						}
					}
				} finally {
					await reader.cancel().catch((): void => {});
					reader.releaseLock();
					sheet.cleanup();
				}
				const content = fragments
					.join("")
					.replace(/(?!\n)\p{Cc}/gu, " ")
					.replace(/[ \t]+/g, " ")
					.trim();
				if (!content) continue;
				const prefix = `${Array.from(page.title).slice(0, 180).join("")}\n${file.title} (p. ${n})\n`;
				for (const section of splitText(content, 2000 - prefix.length)) {
					if (result.length >= MAX_SOURCE_CHUNKS)
						throw new SourceChunkLimitError();
					result.push({
						text: prefix + section,
						data: {
							url,
							pageUrl,
							heading: file.title,
							pdfPage: n,
							attachmentId: file.id,
							pageId: page.id,
						},
					});
				}
			}
		} finally {
			await pdf.loadingTask.destroy();
			withinBudget();
		}
	} catch (error) {
		if (error instanceof ConfluenceError) throw error;
		if (error instanceof Error && error.name === "PasswordException")
			throw new ConfluenceError("pdf_encrypted", "Password-protected PDF.");
		throw new ConfluenceError("pdf_invalid", "Unable to extract PDF text.");
	}
	if (!result.length)
		throw new ConfluenceError(
			"pdf_no_text",
			"PDF contains no extractable text. OCR is not available.",
		);
	return result;
}
