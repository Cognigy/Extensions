import axios from "axios";
import { approvedDownloadUrl, downloadAgent } from "./destinations";
import { parseJsonObject } from "./json";
import { IZohoDeskConnection } from "./types";
import { requiredText } from "./validation";
import { normalizeConnection, requestBudget } from "./zohoDeskClient";
import { ZohoValidationError, serviceError } from "./zohoErrors";

export const ticketAttachmentPath = (ticketId: unknown): string => {
	const id = requiredText(ticketId, "Ticket ID");
	if (id === "." || id === ".." || /[/\\\p{Cc}]/u.test(id)) {
		throw new ZohoValidationError("Invalid Ticket ID.");
	}
	return `/tickets/${encodeURIComponent(id)}/attachments`;
};

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_BASE64_CHARS = 4 * Math.ceil(MAX_ATTACHMENT_BYTES / 3);
// Permit MIME line wrapping and a data URL prefix without accepting unbounded whitespace.
const MAX_RAW_CHARS = MAX_BASE64_CHARS + 1024 * 1024;
const TOO_LARGE = "Attachments larger than 20 MiB are not supported.";
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const parseHeaderFields = (value: unknown): Record<string, string> => {
	const parsedHeaders = parseJsonObject(value, "File URL Headers");
	const headers: Record<string, string> = Object.create(null);

	Object.keys(parsedHeaders).forEach((key: string) => {
		const headerValue = parsedHeaders[key];

		// Never allow destination, framing, range or proxy overrides on a file download.
		if (!/^(?:authorization|accept|x-[a-z0-9-]+)$/i.test(key) || /^x-(?:forwarded|original|rewrite)-/i.test(key)
			|| typeof headerValue !== "string" || /[^\x20-\x7e]/.test(headerValue)) {
			throw new ZohoValidationError("File URL Headers must use supported header names and single-line string values.");
		}

		const normalized = key.toLowerCase();
		if (Object.prototype.hasOwnProperty.call(headers, normalized)) {
			throw new ZohoValidationError("File URL Headers must not contain duplicate names.");
		}
		headers[normalized] = headerValue;
	});

	return headers;
};

export interface IFileDownloadConfig {
	connection: IZohoDeskConnection;
	fileUrl?: string;
	fileUrlHeadersOrigin?: string;
	fileUrlHeaders?: unknown;
}

export const getUrlFile = async (
	config: IFileDownloadConfig, fileName: string, mimeType: string, deadline: number
): Promise<Buffer> => {
	const connection = normalizeConnection(config.connection);
	const headers = parseHeaderFields(config.fileUrlHeaders);
	const origin = Object.keys(headers).length ? requiredText(config.fileUrlHeadersOrigin, "File URL Headers Origin") : undefined;
	const url = approvedDownloadUrl(config.fileUrl, connection.allowedDownloadOrigins, origin);
	const budget = requestBudget(deadline, connection.requestTimeoutMs);

	try {
		const response = await axios.get(url, {
			// A shared Axios instance may have authentication defaults from unrelated requests.
			// Apply only the headers bound to this file origin after Axios merges defaults.
			auth: null,
			params: null,
			transformRequest: (_data, outbound) => {
				outbound.clear();
				outbound.set(headers);
				return undefined;
			},
			httpsAgent: downloadAgent,
			proxy: false,
			maxRedirects: 0,
			responseType: "arraybuffer",
			maxContentLength: MAX_ATTACHMENT_BYTES,
			timeout: budget.timeout,
			signal: budget.signal
		});

		if (response.status !== 200) {
			throw serviceError({ response }, "download");
		}
		if (!response.data?.byteLength || response.data.byteLength > MAX_ATTACHMENT_BYTES) {
			throw new ZohoValidationError("Expected a non-empty attachment of at most 20 MiB.");
		}

		const htmlType = /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i;
		if (htmlType.test(String(response.headers?.["content-type"])) &&
			!htmlType.test(mimeType) && !/\.x?html?$/i.test(fileName)) {
			throw new ZohoValidationError("Unexpected HTML document.");
		}

		return Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data);
	} catch (error) {
		// The provider can return signed URLs or credentials in its error response.
		throw error instanceof ZohoValidationError ? error : serviceError(error, "download");
	}
};

export const decodeBase64File = (value: unknown): Buffer => {
	if (typeof value !== "string" || !value) {
		throw new ZohoValidationError("Base64 Content is required.");
	}
	if (value.length > MAX_RAW_CHARS) {
		throw new ZohoValidationError("Base64 Content exceeds the raw input limit.");
	}

	const base64Content = value.trim().replace(/^data:[^;,]{0,255};base64,/i, "").replace(/\s+/g, "");
	if (base64Content.length > MAX_BASE64_CHARS) {
		throw new ZohoValidationError(TOO_LARGE);
	}

	if (!base64Content || base64Content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64Content)) {
		throw new ZohoValidationError("Base64 Content must be valid base64.");
	}

	const padding = base64Content.endsWith("==") ? 2 : base64Content.endsWith("=") ? 1 : 0;
	if (base64Content.length / 4 * 3 - padding > MAX_ATTACHMENT_BYTES) {
		throw new ZohoValidationError(TOO_LARGE);
	}

	// Any unused low bits of the final sextet must be zero. Avoid a full re-encoding.
	const last = BASE64_ALPHABET.indexOf(base64Content[base64Content.length - padding - 1]);
	if ((padding === 2 && last % 16 !== 0) || (padding === 1 && last % 4 !== 0)) {
		throw new ZohoValidationError("Base64 Content must be valid base64.");
	}

	return Buffer.from(base64Content, "base64");
};
