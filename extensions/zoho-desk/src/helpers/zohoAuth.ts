import axios from "axios";
import { createHash } from "crypto";
import { hasDeskResponseError } from "./deskResults";
import { INormalizedZohoDeskConnection } from "./types";
import { serviceError, ZohoServiceError, ZohoValidationError } from "./zohoErrors";

const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 10;
const MAX_CLIENTS = 128;
const SHARED_REQUEST_TIMEOUT_MS = 8000;

export const createDeadline = (): number => Date.now() + 18000;

export const requestBudget = (deadline: number, timeoutMs: number): { timeout: number; signal: AbortSignal } => {
	const timeout = Math.min(timeoutMs, deadline - Date.now());
	if (!Number.isSafeInteger(timeout) || timeout < 1000) {
		throw new ZohoValidationError("Insufficient time remaining for another Zoho Desk request.");
	}
	return { timeout, signal: AbortSignal.timeout(timeout) };
};

interface IGrant {
	token: string;
	expiresAt: number;
	organization?: Promise<string>;
}

interface IClientState {
	grant?: IGrant;
	refresh?: Promise<IGrant>;
	attempts: number[];
	retryAt: number;
}

// Warm-worker cache only. Never retain client secrets, refresh tokens, requests or flow data.
const clients = new Map<string, IClientState>();
const stateFor = (connection: INormalizedZohoDeskConnection): IClientState => {
	// Explicit org IDs are applied per request. Changing org must not reset a refresh token's quota.
	const key = createHash("sha256").update(JSON.stringify([
		connection.dataCenter, connection.clientId, connection.clientSecret, connection.refreshToken
	])).digest("hex");
	const now = Date.now();
	for (const [id, state] of clients) {
		if (state.grant && now >= state.grant.expiresAt) {
			state.grant = undefined;
		}
		state.attempts = state.attempts.filter(time => time > now - WINDOW_MS);
		if (!state.grant && !state.refresh && !state.attempts.length && state.retryAt <= now) {
			clients.delete(id);
		}
	}
	const previous = clients.get(key);
	if (previous) {
		clients.delete(key);
		clients.set(key, previous);
		return previous;
	}
	if (clients.size >= MAX_CLIENTS) {
		// Never evict an in-flight refresh or an active throttle window.
		const candidate = Array.from(clients).find(([, state]) => !state.refresh && !state.attempts.length && state.retryAt <= now);
		if (!candidate) {
			throw new ZohoServiceError("oauth", "Zoho OAuth cache is busy. Try again later.");
		}
		clients.delete(candidate[0]);
	}
	const newState: IClientState = { attempts: [], retryAt: 0 };
	clients.set(key, newState);
	return newState;
};

// The transport has its own bound. All callers, including the first, wait with their own deadline.
const waitFor = async <T>(pending: Promise<T>, signal: AbortSignal, stage: "oauth" | "organization"): Promise<T> => {
	let rejectOnTimeout: () => void;
	const timeout = new Promise<never>((_, reject) => {
		rejectOnTimeout = () => reject(new ZohoServiceError(stage, "Zoho Desk request timed out."));
		signal.addEventListener("abort", rejectOnTimeout, { once: true });
	});
	try {
		return await Promise.race([pending, timeout]);
	} finally {
		signal.removeEventListener("abort", rejectOnTimeout);
	}
};

const refreshGrant = async (connection: INormalizedZohoDeskConnection, state: IClientState): Promise<IGrant> => {
	const started = Date.now();
	const body = new URLSearchParams({
		refresh_token: connection.refreshToken, client_id: connection.clientId,
		client_secret: connection.clientSecret, grant_type: "refresh_token"
	});
	state.attempts.push(started);
	try {
		const response = await axios.post(`${connection.accountsBaseUrl}/oauth/v2/token`, body.toString(), {
			headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
			maxRedirects: 0,
			timeout: SHARED_REQUEST_TIMEOUT_MS,
			signal: AbortSignal.timeout(SHARED_REQUEST_TIMEOUT_MS)
		});
		const token = response.data?.access_token;
		if (response.status !== 200 || response.data?.error || typeof token !== "string" ||
			!token || token.length > 8192 || /[^\x21-\x7e]/.test(token)) {
			throw serviceError({ response }, "oauth");
		}
		const seconds = response.data.expires_in ?? 3600;
		if (!/^[1-9]\d*$/.test(String(seconds)) || !Number.isSafeInteger(Number(seconds))) {
			throw new ZohoServiceError("oauth", "Invalid Zoho OAuth expiry.");
		}
		const lifetime = Math.min(Number(seconds), 3600) * 1000;
		const expiresAt = started + lifetime - Math.min(60000, Math.floor(lifetime / 10));
		if (expiresAt <= Date.now()) {
			throw new ZohoServiceError("oauth", "Zoho OAuth returned an expired token.");
		}
		state.grant = { token, expiresAt };
		return state.grant;
	} catch (error) {
		const failure = serviceError(error, "oauth");
		if (failure.errorCode === "TOO_MANY_REQUESTS") {
			const retryAfterSeconds = failure.retryAfterSeconds ?? WINDOW_MS / 1000;
			state.retryAt = Date.now() + retryAfterSeconds * 1000;
			throw new ZohoServiceError("oauth", failure.message, { ...failure, retryAfterSeconds });
		}
		throw failure;
	}
};

const getGrant = async (connection: INormalizedZohoDeskConnection, state: IClientState, deadline: number): Promise<IGrant> => {
	const budget = requestBudget(deadline, connection.requestTimeoutMs);
	if (state.grant) {
		return state.grant;
	}
	if (state.refresh) {
		return waitFor(state.refresh, budget.signal, "oauth");
	}
	const now = Date.now();
	const retryAt = Math.max(state.retryAt, state.attempts.length >= MAX_REQUESTS ? state.attempts[0] + WINDOW_MS : 0);
	if (retryAt > now) {
		throw new ZohoServiceError("oauth", "Zoho OAuth rate limit reached. Wait before retrying.", {
			status: 429, errorCode: "TOO_MANY_REQUESTS", retryAfterSeconds: Math.ceil((retryAt - now) / 1000)
		});
	}
	// Only the shared operation can clear the pending refresh. Later callers may still need it.
	state.refresh = refreshGrant(connection, state).finally(() => {
		state.refresh = undefined;
	});
	return waitFor(state.refresh, budget.signal, "oauth");
};

const lookupOrganization = async (connection: INormalizedZohoDeskConnection, grant: IGrant, deadline: number): Promise<string> => {
	const budget = requestBudget(deadline, connection.requestTimeoutMs);
	if (connection.orgId) {
		return connection.orgId;
	}
	if (grant.organization) {
		return waitFor(grant.organization, budget.signal, "organization");
	}
	grant.organization = axios.get(`${connection.apiBaseUrl}/organizations`, {
		headers: { Accept: "application/json", Authorization: `Zoho-oauthtoken ${grant.token}` },
		maxRedirects: 0,
		timeout: SHARED_REQUEST_TIMEOUT_MS,
		signal: AbortSignal.timeout(SHARED_REQUEST_TIMEOUT_MS)
	}).then(response => {
		const page = response.data;
		const entries = page?.data;
		// Unknown pagination or error metadata cannot establish that the choice is unique.
		if (response.status !== 200 || !Array.isArray(entries) || entries.length !== 1 ||
			Object.keys(page).some(key => key !== "data" && !(key === "hasMore" && page.hasMore === false)) ||
			!validOrgId(entries[0]?.id) || hasDeskResponseError(page)) {
			throw new ZohoServiceError("organization", "Set an explicit Zoho organization ID. No unique organization was returned.");
		}
		return String(entries[0].id);
	}).catch(error => {
		grant.organization = undefined;
		throw serviceError(error, "organization");
	});
	return waitFor(grant.organization, budget.signal, "organization");
};

export const validOrgId = (value: unknown): boolean =>
	(typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value)) || (Number.isSafeInteger(value) && Number(value) > 0);

export const accessToken = async (connection: INormalizedZohoDeskConnection): Promise<string> =>
	(await getGrant(connection, stateFor(connection), createDeadline())).token;

export const withAuthorization = async <T>(
	connection: INormalizedZohoDeskConnection, deadline: number, read: boolean,
	invoke: (token: string, orgId: string) => Promise<T>
): Promise<T> => {
	const state = stateFor(connection);
	let originalOrgId: string | undefined;
	for (let attempt = 0; ; attempt++) {
		const grant = await getGrant(connection, state, deadline);
		try {
			const orgId = await lookupOrganization(connection, grant, deadline);
			if (originalOrgId && originalOrgId !== orgId) {
				throw new ZohoServiceError("organization", "Organization changed during token renewal. Set an explicit Zoho organization ID.", {
					errorCode: "OAUTH_ORG_MISMATCH"
				});
			}
			originalOrgId = orgId;
			return await invoke(grant.token, orgId);
		} catch (error) {
			if (!(error instanceof ZohoServiceError) || error.status !== 401 ||
				!["INVALID_OAUTH", "INVALID_OAUTHTOKEN", "UNAUTHORIZED"].includes(error.errorCode)) {
				throw error;
			}
			// A late 401 for a previous token must not invalidate a newer grant.
			if (state.grant === grant) {
				state.grant = undefined;
			}
			if (attempt || (!read && error.stage !== "organization")) {
				throw error;
			}
		}
	}
};
