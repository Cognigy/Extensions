import { malformed } from "../client";
import { type PageItem, pageListing } from "./pageListing";

interface Attachment extends PageItem {
	pageId?: string;
	mediaType?: string;
	fileSize?: number;
	createdAt?: string;
	version?: { number?: number };
}

export const getAttachmentsNode = pageListing<Attachment>({
	type: "getAttachments",
	name: "Get Attachments",
	key: "confluence.attachments",
	route: "attachments",
	description: "List attachment details and links without downloading files.",
	metadata(item, pageId, origin) {
		const version = item.version?.number;
		if (
			(item.pageId != null && item.pageId !== pageId) ||
			(item.mediaType != null && typeof item.mediaType !== "string") ||
			(item.createdAt != null && typeof item.createdAt !== "string") ||
			(item.fileSize != null &&
				(!Number.isSafeInteger(item.fileSize) || item.fileSize < 0)) ||
			(version != null && (!Number.isSafeInteger(version) || version < 1)) ||
			!item.title ||
			/^(?:\.|\.\.)$|[\\/]/.test(item.title)
		)
			malformed("Invalid attachment details or mismatched page ID.");

		// Rebuild the site links from metadata. Never copy a signed URL, its
		// query parameters or a redirect destination into Input or Context.
		const query = new URLSearchParams({ pageId });
		const number = item.id.match(/^(?:att)?(\d+)$/)?.[1];
		if (number) query.set("preview", `/${pageId}/${number}/${item.title}`);
		return {
			id: item.id,
			type: "attachment",
			title: item.title,
			status: item.status,
			pageId,
			mediaType: item.mediaType,
			fileSize: item.fileSize,
			createdAt: item.createdAt,
			version,
			webLink: `${origin}/wiki/pages/viewpageattachments.action?${query}`,
			downloadLink: `${origin}/wiki/download/attachments/${pageId}/${encodeURIComponent(item.title)}`,
		};
	},
});
