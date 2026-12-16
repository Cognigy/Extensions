import axios, { AxiosRequestConfig, Method } from "axios";
import { hasDeskResponseError } from "./deskResults";
import { INormalizedZohoDeskConnection, IZohoDeskConnection } from "./types";
import { integerInRange, optionalText, requiredText } from "./validation";
import { accessToken, createDeadline, requestBudget, validOrgId, withAuthorization } from "./zohoAuth";
import { serviceError, ZohoServiceError, ZohoValidationError } from "./zohoErrors";

export { createDeadline, requestBudget } from "./zohoAuth";
export { isZohoHttpStatus, serializeZohoError } from "./zohoErrors";

const DEFAULT_DATA_CENTER = "com";
const DEFAULT_REQUEST_TIMEOUT_MS = 8000;
const MIN_REQUEST_TIMEOUT_MS = 1000;
const MAX_REQUEST_TIMEOUT_MS = 15000;
const NO_CACHE_HEADERS: Record<string, string> = {
	"Cache-Control": "no-cache, no-store, max-age=0",
	Pragma: "no-cache",
	Expires: "0"
};

interface IZohoDataCenterUrls {
	accountsBaseUrl: string;
	apiBaseUrl: string;
}

const DATA_CENTER_URLS: Record<string, IZohoDataCenterUrls> = {
	com: {
		accountsBaseUrl: "https://accounts.zoho.com",
		apiBaseUrl: "https://desk.zoho.com/api/v1"
	},
	eu: {
		accountsBaseUrl: "https://accounts.zoho.eu",
		apiBaseUrl: "https://desk.zoho.eu/api/v1"
	},
	in: {
		accountsBaseUrl: "https://accounts.zoho.in",
		apiBaseUrl: "https://desk.zoho.in/api/v1"
	},
	"com.au": {
		accountsBaseUrl: "https://accounts.zoho.com.au",
		apiBaseUrl: "https://desk.zoho.com.au/api/v1"
	},
	jp: {
		accountsBaseUrl: "https://accounts.zoho.jp",
		apiBaseUrl: "https://desk.zoho.jp/api/v1"
	},
	ca: {
		accountsBaseUrl: "https://accounts.zohocloud.ca",
		apiBaseUrl: "https://desk.zohocloud.ca/api/v1"
	},
	sa: {
		accountsBaseUrl: "https://accounts.zoho.sa",
		apiBaseUrl: "https://desk.zoho.sa/api/v1"
	},
	uk: {
		accountsBaseUrl: "https://accounts.zoho.uk",
		apiBaseUrl: "https://desk.zoho.uk/api/v1"
	}
};

export interface IZohoRequestOptions {
	method: Method;
	path: string;
	params?: Record<string, unknown>;
	data?: unknown;
	headers?: Record<string, string>;
	responseType?: AxiosRequestConfig["responseType"];
	deadline?: number;
	expectedStatus?: number;
}

export const normalizeDataCenter = (value: unknown): string => {
	const dataCenter = (optionalText(value) || DEFAULT_DATA_CENTER).toLowerCase();
	if (!Object.prototype.hasOwnProperty.call(DATA_CENTER_URLS, dataCenter)) {
		throw new ZohoValidationError(`Zoho Data Center must be one of ${Object.keys(DATA_CENTER_URLS).join(", ")}.`);
	}
	return dataCenter;
};

export const getZohoDeskBaseUrls = (value?: unknown): IZohoDataCenterUrls =>
	({ ...DATA_CENTER_URLS[normalizeDataCenter(value)] });

export const normalizeConnection = (connection: IZohoDeskConnection): INormalizedZohoDeskConnection => {
	const dataCenter = normalizeDataCenter(connection?.dataCenter);
	const urls = getZohoDeskBaseUrls(dataCenter);
	// Old exports can contain URL overrides. Never send OAuth secrets to an arbitrary host.
	for (const key of ["accountsBaseUrl", "apiBaseUrl"] as const) {
		const override = optionalText(connection?.[key]);
		if (override && override.replace(/\/+$/, "") !== urls[key]) {
			throw new ZohoValidationError("Custom Zoho URLs are unsupported. Select the matching data center.");
		}
	}
	const selected = optionalText(connection?.orgId);
	const orgId = selected?.toLowerCase() === "auto" ? undefined : selected;
	if (orgId && !validOrgId(orgId)) {
		throw new ZohoValidationError("Invalid Zoho organization ID.");
	}
	return {
		clientId: requiredText(connection?.clientId, "Zoho Client ID"),
		clientSecret: requiredText(connection?.clientSecret, "Zoho Client Secret"),
		refreshToken: requiredText(connection?.refreshToken, "Zoho Refresh Token"),
		orgId,
		allowedDownloadOrigins: optionalText(connection?.allowedDownloadOrigins),
		dataCenter,
		...urls,
		requestTimeoutMs: integerInRange(connection?.requestTimeoutMs, "Request Timeout",
			DEFAULT_REQUEST_TIMEOUT_MS, MIN_REQUEST_TIMEOUT_MS, MAX_REQUEST_TIMEOUT_MS)
	};
};

export const getAccessToken = async (connection: IZohoDeskConnection): Promise<string> =>
	accessToken(normalizeConnection(connection));

export const resolveZohoOrganization = async (
	connection: IZohoDeskConnection, deadline = createDeadline()
): Promise<{ orgId: string; dataCenter: string }> => {
	const normalized = normalizeConnection(connection);
	return withAuthorization(normalized, deadline, true, async (_token, orgId) => ({
		orgId, dataCenter: normalized.dataCenter
	}));
};

export const zohoDeskRequest = async <T>(connection: IZohoDeskConnection, options: IZohoRequestOptions): Promise<T> => {
	const normalized = normalizeConnection(connection);
	const deadline = options.deadline ?? createDeadline();
	const read = String(options.method).toUpperCase() === "GET";
	const customHeaders = options.headers || {};
	if (Object.keys(customHeaders).some(key => key.toLowerCase() !== "content-type")) {
		throw new ZohoValidationError("Only Content-Type may be set by a Desk operation.");
	}
	const path = options.path.startsWith("/") ? options.path : `/${options.path}`;
	if (/^\/\/|[\\?#\s]|\/(?:\.|%2e){1,2}(?:\/|$)/i.test(path)) {
		throw new ZohoValidationError("Invalid Zoho Desk API path.");
	}

	return withAuthorization(normalized, deadline, read, async (token, orgId) => {
		const budget = requestBudget(deadline, normalized.requestTimeoutMs);
		const headers: Record<string, string> = {
			Accept: "application/json",
			Authorization: `Zoho-oauthtoken ${token}`,
			orgId,
			...(read ? NO_CACHE_HEADERS : {}),
			...(Object.keys(customHeaders).length ? customHeaders : { "Content-Type": "application/json" })
		};
		let response;
		try {
			response = await axios({
				method: options.method,
				url: `${normalized.apiBaseUrl}${path}`,
				params: options.params,
				data: options.data,
				headers,
				responseType: options.responseType,
				maxRedirects: 0,
				timeout: budget.timeout,
				signal: budget.signal
			});
		} catch (error) {
			throw serviceError(error, "desk", !read);
		}
		if (response.status < 200 || response.status >= 300) {
			throw serviceError({ response }, "desk", !read);
		}
		const body = response.status === 204 ? null : response.data;
		if (response.status === 206 || (options.expectedStatus !== undefined && options.expectedStatus !== response.status) ||
			(response.status !== 204 && (!options.responseType || options.responseType === "json") &&
				(!body || typeof body !== "object" || hasDeskResponseError(body)))) {
			throw new ZohoServiceError("desk", read ? "Invalid or incomplete Zoho Desk response." :
				"Zoho Desk did not confirm the write. Check the result before retrying.", {
				status: response.status, unconfirmed: !read
			});
		}
		return body as T;
	});
};
