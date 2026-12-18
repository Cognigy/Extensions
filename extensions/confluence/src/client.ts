export interface Connection {
	domain?: string;
	email: string;
	key: string;
}

export type Category =
	| "configuration"
	| "authentication"
	| "forbidden"
	| "not_found"
	| "rate_limit"
	| "upstream"
	| "http"
	| "timeout"
	| "network"
	| "invalid_response"
	| "pagination"
	| "size"
	| "pdf_no_text"
	| "pdf_invalid"
	| "pdf_encrypted"
	| "download_redirect"
	| "unexpected";

export class ConfluenceError extends Error {
	constructor(
		readonly category: Category,
		message: string,
		readonly httpStatus?: number,
	) {
		super(message);
		this.name = "ConfluenceError";
	}
}

export function asError(error: unknown): ConfluenceError {
	// Never pass through provider JSON, raw network errors, credentials or CQL.
	return error instanceof ConfluenceError
		? error
		: new ConfluenceError("unexpected", "Unexpected extension error.");
}

export function invalid(message: string): never {
	throw new ConfluenceError("configuration", message);
}
export function malformed(message: string): never {
	throw new ConfluenceError("invalid_response", message);
}
export function parseHttps(value: string): URL {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		invalid("Enter a valid HTTPS URL.");
	}
	if (url.protocol !== "https:" || url.username || url.password)
		invalid("Use an HTTPS URL without embedded credentials.");
	return url;
}
export function normalizeDomain(value?: string): string {
	if (!value?.trim()) invalid("Domain is required.");
	const u = parseHttps(value.trim());
	if (u.search || u.hash)
		invalid("Domain must not include a query or fragment.");
	const path = u.pathname.replace(/\/+$/, "");
	if (u.hostname === "api.atlassian.com") {
		if (
			u.port ||
			!/^\/ex\/confluence\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(
				path,
			)
		)
			invalid(
				"Invalid gateway Domain. Use https://api.atlassian.com/ex/confluence/<cloudId> without /wiki.",
			);
	} else if (
		u.hostname.startsWith("api.atlassian.com") ||
		path.startsWith("/ex/confluence/")
	)
		invalid("Invalid gateway host. Use https://api.atlassian.com.");
	else if (path.endsWith("/wiki"))
		invalid("Remove /wiki from the Domain field.");
	return u.origin + path;
}

function statusError(status: number, url: string): ConfluenceError {
	const messages: Record<number, [Category, string]> = {
		400: ["http", "Check the request parameters."],
		401: ["authentication", "Check the account email, token and gateway."],
		403: ["forbidden", "Check app access, token scopes and permissions."],
		404: [
			"not_found",
			"Page unavailable or endpoint not found. Check the Cloud ID, resource ID and visibility.",
		],
		429: ["rate_limit", "Atlassian rate limit reached. Try again later."],
	};
	const [kind, reason] =
		messages[status] ??
		(status >= 500
			? ["upstream", "Confluence service error."]
			: ["http", "Confluence request failed."]);
	const target = new URL(url);
	// Only a known API path is included. Never show the query or response body.
	return new ConfluenceError(
		kind,
		"Confluence HTTP " +
			status +
			" GET " +
			target.origin +
			target.pathname +
			". " +
			reason,
		status,
	);
}
function retryDelay(value: string | null, attempt: number): number {
	if (value?.trim()) {
		if (/^\d+(?:\.\d+)?$/.test(value.trim()))
			return Math.ceil(Number(value) * 1000);
		const moment = Date.parse(value);
		if (Number.isFinite(moment)) return Math.max(0, moment - Date.now());
	}
	return 300 * 2 ** attempt;
}
const retryable = new Set([429, 502, 503, 504]);
const FLOW_BUDGET = 17000;
const PER_ATTEMPT = 6000;

export interface RequestState {
	deadline: number;
	retryCount: number;
	httpStatus: number | null;
}
export function requestState(): RequestState {
	return {
		deadline: Date.now() + FLOW_BUDGET,
		retryCount: 0,
		httpStatus: null,
	};
}
export interface Reply<T> {
	data: T;
	link: string | null;
	status: number;
}

function authorization(connection: Connection) {
	const token = Buffer.from(`${connection.email}:${connection.key}`).toString(
		"base64",
	);
	return `Basic ${token}`;
}

async function request<T>(
	url: string,
	state: RequestState,
	connection?: Connection,
): Promise<Reply<T>> {
	const headers = connection
		? {
				Accept: "application/json",
				Authorization: authorization(connection),
			}
		: undefined;
	for (let attempt = 0; ; attempt++) {
		const remaining = state.deadline - Date.now();
		state.httpStatus = null;
		if (remaining <= 0)
			throw new ConfluenceError("timeout", "Confluence time budget exhausted.");
		const signal = AbortSignal.timeout(Math.min(PER_ATTEMPT, remaining));
		let response: Response;
		try {
			response = await fetch(url, {
				method: "GET",
				redirect: "error",
				credentials: "omit",
				headers,
				signal,
			});
		} catch {
			throw new ConfluenceError(
				signal.aborted ? "timeout" : "network",
				signal.aborted
					? "Confluence request timed out."
					: "Unable to reach Confluence over HTTPS.",
			);
		}
		state.httpStatus = response.status;
		if (response.status === 206) {
			await response.body?.cancel().catch((): void => {});
			malformed("Unexpected partial HTTP response (206).");
		}
		if (!response.ok) {
			const delay = retryDelay(response.headers?.get("retry-after"), attempt);
			await response.body?.cancel().catch((): void => {});
			if (
				attempt < 2 &&
				retryable.has(response.status) &&
				Date.now() + delay + 250 < state.deadline
			) {
				state.retryCount++;
				if (delay > 0)
					await new Promise<void>((resolve) => setTimeout(resolve, delay));
				continue;
			}
			throw statusError(response.status, url);
		}
		let data: T;
		try {
			data = await response.json();
		} catch {
			if (signal.aborted)
				throw new ConfluenceError(
					"timeout",
					"Timed out reading the Confluence response.",
				);
			malformed("Invalid Confluence JSON.");
		}
		return {
			data,
			status: response.status,
			link: response.headers?.get("link") ?? null,
		};
	}
}

export async function discoverGateway(site: URL): Promise<string> {
	if (!/^[a-z0-9-]+\.atlassian\.net$/i.test(site.host))
		invalid("Enter the original Atlassian Cloud site URL.");
	const { data } = await request<{ cloudId?: string }>(
		`${site.origin}/_edge/tenant_info`,
		requestState(),
	);
	if (
		typeof data?.cloudId !== "string" ||
		!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(data.cloudId)
	)
		malformed("Invalid Atlassian Cloud ID response.");
	return `https://api.atlassian.com/ex/confluence/${data.cloudId}`;
}

export class Client {
	readonly base: string;
	readonly gateway: boolean;
	constructor(
		private readonly connection: Connection,
		private readonly state?: RequestState,
	) {
		this.base = normalizeDomain(connection?.domain);
		this.gateway = new URL(this.base).hostname === "api.atlassian.com";
		if (!connection?.email?.trim() || !connection?.key?.trim())
			invalid("Connection email and key are required.");
	}
	// Use only locally constructed routes. Remote next-links never choose the host.
	get<T>(path: string, params?: URLSearchParams): Promise<Reply<T>> {
		if (!path.startsWith("/wiki/")) invalid("Invalid Confluence API path.");
		// A Flow has one deadline. A background Knowledge import has a separate budget per GET.
		return request<T>(
			this.base + path + (params?.size ? `?${params}` : ""),
			this.state ?? requestState(),
			this.connection,
		);
	}

	// Only the documented Confluence download endpoint receives credentials.
	async download(path: string, maxBytes: number): Promise<Uint8Array> {
		if (
			!/^\/wiki\/rest\/api\/content\/\d+\/child\/attachment\/(?:att)?\d+\/download(?:\?version=\d+)?$/.test(
				path,
			) ||
			!Number.isSafeInteger(maxBytes) ||
			maxBytes < 1
		)
			invalid("Invalid attachment request.");
		const start = this.base + path;
		const deadline = Date.now() + 30000;
		for (let attempt = 0; ; attempt++) {
			const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
			try {
				const response = await this.attachmentResponse(start, signal);
				if (response.status === 200)
					return await boundedBody(response, maxBytes);
				const delay = retryDelay(response.headers.get("retry-after"), attempt);
				await response.body?.cancel().catch((): void => {});
				if (
					attempt < 2 &&
					retryable.has(response.status) &&
					Date.now() + delay + 250 < deadline
				) {
					if (delay)
						await new Promise<void>((resolve) => setTimeout(resolve, delay));
					continue;
				}
				// Signed media URLs are deliberately omitted from errors.
				throw statusError(response.status, start);
			} catch (error) {
				if (error instanceof ConfluenceError) throw error;
				throw new ConfluenceError(
					signal.aborted ? "timeout" : "network",
					"Attachment download failed.",
				);
			}
		}
	}

	private async attachmentResponse(
		start: string,
		signal: AbortSignal,
	): Promise<Response> {
		let url = new URL(start);
		const initialOrigin = url.origin;
		for (let hop = 0; hop <= 3; hop++) {
			const headers: Record<string, string> = {
				Accept: "application/pdf, application/octet-stream, */*",
			};
			if (hop === 0) headers.Authorization = authorization(this.connection);
			const response = await fetch(url.href, {
				method: "GET",
				redirect: "manual",
				credentials: "omit",
				headers,
				signal,
			});
			if (![301, 302, 303, 307, 308].includes(response.status)) return response;
			const location = response.headers.get("location");
			await response.body?.cancel().catch((): void => {});
			if (!location || !URL.canParse(location, url)) break;
			url = new URL(location, url);
			if (
				url.protocol !== "https:" ||
				url.username ||
				url.password ||
				(url.origin !== initialOrigin &&
					url.origin !== "https://api.media.atlassian.com")
			)
				break;
		}
		throw new ConfluenceError(
			"download_redirect",
			"Unsupported attachment redirect.",
		);
	}
}

async function boundedBody(
	response: Response,
	maxBytes: number,
): Promise<Uint8Array> {
	const declared = response.headers.get("content-length");
	const sizeError = () =>
		new ConfluenceError("size", "PDF download exceeds the size limit.");
	if (declared && Number(declared) > maxBytes) {
		await response.body?.cancel().catch((): void => {});
		throw sizeError();
	}
	if (!response.body) malformed("Empty attachment download.");
	const reader = response.body.getReader();
	const blocks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) throw sizeError();
			blocks.push(value);
		}
	} finally {
		await reader.cancel().catch((): void => {});
		reader.releaseLock();
	}
	if (
		!size ||
		(declared &&
			!response.headers.get("content-encoding") &&
			Number(declared) !== size)
	)
		malformed("Incomplete attachment download.");
	const data = new Uint8Array(size);
	let offset = 0;
	for (const block of blocks) {
		data.set(block, offset);
		offset += block.byteLength;
	}
	return data;
}
