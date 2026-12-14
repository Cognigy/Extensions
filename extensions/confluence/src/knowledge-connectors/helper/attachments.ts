import { type Client, ConfluenceError, malformed } from "../../client";
import { listUnique } from "../../pagination";

export const MAX_PDF_BYTES = 10 * 1024 * 1024;

export interface PdfAttachment {
	id: string;
	title: string;
	fileSize?: number;
	version?: { number: number };
}

interface Attachment extends PdfAttachment {
	pageId?: string;
	mediaType?: string;
	status?: string;
}

function validatePageId(pageId: string) {
	if (typeof pageId !== "string" || !/^\d+$/.test(pageId))
		malformed("Invalid page ID for attachments.");
}

function validateAttachment(item: Attachment, pageId: string) {
	if (
		typeof item?.id !== "string" ||
		!/^(?:att)?\d+$/.test(item.id) ||
		(item.pageId !== undefined && item.pageId !== pageId) ||
		(item.status !== undefined && item.status !== "current") ||
		typeof item.title !== "string" ||
		!item.title.trim() ||
		/^(?:\.|\.\.)$|[\\/\p{Cc}\p{Cs}]/u.test(item.title) ||
		(item.mediaType !== undefined && typeof item.mediaType !== "string") ||
		(item.fileSize !== undefined &&
			(!Number.isSafeInteger(item.fileSize) || item.fileSize < 0)) ||
		(item.version !== undefined &&
			(!Number.isSafeInteger(item.version?.number) || item.version.number < 1))
	)
		malformed("Invalid Confluence attachment metadata.");
}

export async function listPdfs(
	client: Client,
	pageId: string,
): Promise<PdfAttachment[]> {
	validatePageId(pageId);
	// Match the download API's current status. Filter locally so a PDF served
	// as application/octet-stream still qualifies by filename.
	const { rows } = await listUnique<Attachment>(
		client,
		`/wiki/api/v2/pages/${pageId}/attachments`,
		new URLSearchParams({ status: "current", limit: "250" }),
		{ complete: true },
		(item) => validateAttachment(item, pageId),
		(item) =>
			/\.pdf$/i.test(item.title.trim()) ||
			item.mediaType?.split(";", 1)[0].trim().toLowerCase() ===
				"application/pdf",
	);
	// Exclude provider links, signed URLs and unrelated version metadata.
	return rows.map(({ item: { id, title, fileSize, version } }) => ({
		id,
		title,
		...(fileSize !== undefined && { fileSize }),
		...(version && { version: { number: version.number } }),
	}));
}

export async function downloadPdf(
	client: Client,
	pageId: string,
	attachment: PdfAttachment,
): Promise<Uint8Array> {
	validatePageId(pageId);
	validateAttachment(attachment, pageId);
	const { id, version, fileSize } = attachment;
	if (fileSize > MAX_PDF_BYTES)
		throw new ConfluenceError("size", "PDF attachment exceeds 10 MiB.");

	// REST v1 needs the att prefix. Pin the version when supplied so updates
	// between listing and download cannot substitute a different revision.
	const attachmentId = id.startsWith("att") ? id : `att${id}`;
	const query = version ? `?version=${version.number}` : "";
	const bytes = await client.download(
		`/wiki/rest/api/content/${pageId}/child/attachment/${attachmentId}/download${query}`,
		MAX_PDF_BYTES,
	);
	if (fileSize !== undefined && bytes.byteLength !== fileSize)
		malformed("Downloaded attachment size differs from the listed size.");
	const prefix = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
	if (!/^[ \t\r\n\f]*%PDF-\d\.\d/.test(prefix))
		malformed("Missing PDF header in Confluence attachment.");
	return bytes;
}
