/** Only use for local validation messages that are safe to show to the flow author. */
export class ZohoValidationError extends Error {}

type Stage = "oauth" | "organization" | "desk" | "download";

interface IErrorFields {
	status?: number;
	errorCode?: string;
	retryAfterSeconds?: number;
	unconfirmed?: boolean;
}

/** Never attach the Axios request, response, cause or token to an error leaving the client. */
export class ZohoServiceError extends Error implements IErrorFields {
	readonly status?: number;
	readonly errorCode?: string;
	readonly retryAfterSeconds?: number;
	readonly unconfirmed?: boolean;

	constructor(readonly stage: Stage, message: string, fields: IErrorFields = {}) {
		super(message);
		this.status = fields.status;
		this.errorCode = fields.errorCode;
		this.retryAfterSeconds = fields.retryAfterSeconds;
		this.unconfirmed = fields.unconfirmed;
	}
}

const CODES = new Set([
	"INVALID_OAUTH", "INVALID_OAUTHTOKEN", "UNAUTHORIZED", "FORBIDDEN", "OAUTH_ORG_MISMATCH",
	"SCOPE_MISMATCH", "INVALID_DATA", "INVALID_QUERY", "UNPROCESSABLE_ENTITY", "URL_NOT_FOUND",
	"RESOURCE_NOT_FOUND", "THRESHOLD_EXCEEDED", "TOO_MANY_REQUESTS", "LICENSE_ACCESS_LIMITED",
	"INVALID_CLIENT", "INVALID_SECRET", "INVALID_CODE", "INVALID_GRANT", "ACCESS_DENIED"
]);

const retryDelay = (value: unknown): number | undefined => {
	if (typeof value !== "string" && typeof value !== "number") {
		return undefined;
	}
	const seconds = /^\d+$/.test(String(value)) ? Number(value) : Math.ceil((Date.parse(String(value)) - Date.now()) / 1000);
	return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86400) : undefined;
};

const MESSAGES: Record<Stage, string> = {
	oauth: "Zoho OAuth refresh failed. Check the data center and connection credentials.",
	organization: "Zoho Desk organization lookup failed. Check the organization ID and permissions.",
	desk: "Zoho Desk request failed.",
	download: "Attachment download failed."
};

export const serviceError = (error: any, stage: Stage, write = false): ZohoServiceError => {
	if (error instanceof ZohoServiceError) {
		return error;
	}
	const response = error?.response;
	const status = Number.isInteger(response?.status) && response.status >= 100 && response.status <= 599 ? response.status : undefined;
	const body = response?.data;
	const code = body?.errorCode ?? body?.code ?? body?.error;
	const normalized = typeof code === "string" && code.length < 64 ? code.toUpperCase().replace(/ /g, "_") : "";
	const errorCode = CODES.has(normalized) ? normalized : undefined;
	const timedOut = ["ECONNABORTED", "ETIMEDOUT", "ERR_CANCELED"].includes(error?.code);
	// Zoho also uses "Access Denied" for ordinary OAuth client and permission failures.
	const description = typeof body === "string" ? body : body?.error_description;
	const throttled = status === 429 || (stage === "oauth" && (errorCode === "TOO_MANY_REQUESTS" ||
		(typeof description === "string" && /too many requests|maximum request limit reached/i.test(description))));
	const retryAfterSeconds = throttled ? retryDelay(response?.headers?.["retry-after"]) : undefined;
	const unconfirmed = write && (!status || status < 400 || status === 408 || status >= 500);
	let message = MESSAGES[stage];
	if (throttled) {
		message = stage === "oauth" ? "Zoho OAuth rate limit reached. Wait before retrying." : "Request rate limit reached.";
	} else if (timedOut) {
		message = stage === "download" ? "Attachment download timed out." : "Zoho Desk request timed out.";
	} else if (errorCode === "SCOPE_MISMATCH") {
		message = "The Zoho OAuth token lacks a required scope.";
	} else if (errorCode === "OAUTH_ORG_MISMATCH") {
		message = "The organization ID does not match the Zoho OAuth grant.";
	}
	if (unconfirmed) {
		message += " Check Zoho Desk before retrying this write.";
	}
	return new ZohoServiceError(stage, message, {
		status, errorCode: throttled ? "TOO_MANY_REQUESTS" : errorCode, retryAfterSeconds, unconfirmed
	});
};

export const serializeZohoError = (error: unknown): { error: Record<string, unknown>; unconfirmed?: true } => {
	if (error instanceof ZohoValidationError) {
		return { error: { message: error.message.slice(0, 500) } };
	}
	const safe = serviceError(error, "desk");
	const fields: Record<string, unknown> = { message: safe.message };
	if (safe.status) {
		fields.status = safe.status;
	}
	if (safe.errorCode) {
		fields.errorCode = safe.errorCode;
	}
	if (safe.retryAfterSeconds) {
		fields.retryAfterSeconds = safe.retryAfterSeconds;
	}
	return safe.unconfirmed ? { error: fields, unconfirmed: true } : { error: fields };
};

export const isZohoHttpStatus = (error: any, status: number): boolean =>
	error instanceof ZohoServiceError ? error.stage === "desk" && error.status === status : error?.response?.status === status;
