import { URL } from "url";

// A baseUrl never contains whitespace, control characters or backslashes. The URL parser would silently repair them
// (it deletes tabs and line breaks and turns a backslash into a slash), so such a value is rejected instead.
const UNSAFE_BASE_URL_CHARACTERS = /[\s\u0000-\u001f\u007f-\u009f\\]/;

// "<scheme>://<host>". The URL parser would also accept "https:host", "https:/host" and "https:///host".
const SCHEME_AND_HOST = /^[a-z][a-z0-9+.\-]*:\/\/[^\/]/i;

// "<scheme>://<host>[:<port>]": what is left of a baseUrl after removing it is the path (there is no query string or
// fragment at that point, see below).
const SCHEME_AND_AUTHORITY = /^[a-z][a-z0-9+.\-]*:\/\/[^\/]*/i;

// A "." or ".." path segment, also in its percent-encoded forms ("%2e", ".%2E", "%2e%2e").
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;

// The path of a full webhook URL that was pasted as baseUrl: ".../inbound/<Webhook ID>". A context path that is
// literally called "inbound" ("https://host/inbound") doesn't end in "/inbound/<segment>" and stays valid.
const FULL_WEBHOOK_URL_PATH = /\/inbound\/[^\/]+$/;

// Characters that can't be seen, such as a zero-width space or a left-to-right mark, come along when a value is copied
// from a web page or a chat. They would end up in the URL as %-escapes and in a 404 that is hard to understand, because
// the Connection fields are masked. (The zero-width joiners U+200C and U+200D are left out: some host names need them.)
const INVISIBLE_CHARACTERS = /[\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;

const INVALID_BASE_URL = "The baseUrl of the Camunda Connection must be a valid URL that starts with https:// or http://, without spaces or backslashes";

/**
 * Removes the trailing slashes. A loop instead of /\/+$/, which needs quadratic time for a long run of slashes.
 */
const trimTrailingSlashes = (path: string): string => {
	let end = path.length;
	while (end > 0 && path.charAt(end - 1) === "/") {
		end--;
	}

	return path.slice(0, end);
};

/**
 * Parses a baseUrl or the URL built from it. Returns undefined for everything that is not a plain http:// or https:// URL.
 */
const parseHttpUrl = (url: string): URL | undefined => {
	if (UNSAFE_BASE_URL_CHARACTERS.test(url) || !SCHEME_AND_HOST.test(url)) {
		return undefined;
	}

	try {
		const parsedUrl = new URL(url);
		return parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:" ? parsedUrl : undefined;
	} catch (error) {
		return undefined;
	}
};

/**
 * Builds the URL of a Camunda HTTP Webhook inbound connector from the baseUrl of the Camunda Connection and the
 * Webhook ID of the Node:
 *
 *   <baseUrl>/inbound/<webhookId>
 *
 * Camunda 8 SaaS:       baseUrl = https://<region>.connectors.camunda.io/<clusterId>
 * Camunda Self-Managed: baseUrl = http(s)://<connectors host>[/<contextPath>]
 *
 * The baseUrl is parsed and the returned URL is built from the parsed parts (scheme, host, port and path without a
 * trailing slash). Before it is returned, it is parsed a second time, the way axios does it, and has to give the same
 * origin and the same path, so the request goes to exactly the returned URL. The host is whatever the Connection says:
 * there is no host allow-list, because a Self-Managed installation can be anywhere. Where the API key is sent is
 * decided by whoever creates the Connection.
 *
 * A user name or password (axios would send them as a Basic Authorization header instead of the Bearer header), a
 * query string and a fragment (they would have to be dropped silently, because "/inbound/<webhookId>" has to be
 * appended to the path) and "." or ".." path segments (the URL parsers of Node 22 and Node 24 resolve some of them
 * differently) and invisible characters (a zero-width space from a copy and paste) are rejected instead of being repaired. So is a baseUrl that already ends in "/inbound/<segment>": that
 * is the full webhook URL as the Webhooks tab of the start event shows it, and the request would go to
 * ".../inbound/<id>/inbound/<webhookId>" and end in a 404.
 *
 * The Webhook ID is a CognigyScript field and can contain conversation data. It is encoded, so it can only ever be one
 * path segment. A Webhook ID with a "/" in it (a pasted URL, or a webhook with more than one path segment) is rejected,
 * and so are "." and "..", because the URL parser resolves them against the path.
 *
 * The messages deliberately don't contain the rejected value: they end up in the Project logs and in the stored result,
 * and a mistyped Connection could have an API key in the baseUrl field.
 */
export const buildInboundUrl = (baseUrl: unknown, webhookId: unknown): string => {
	// The Node config is not type-checked at runtime, so a value can be missing or no string.
	const cleanBaseUrl = typeof baseUrl === "string" ? baseUrl.trim() : "";
	if (!cleanBaseUrl) {
		throw new Error("The baseUrl of the Camunda Connection is missing");
	}

	if (INVISIBLE_CHARACTERS.test(cleanBaseUrl)) {
		throw new Error("The baseUrl of the Camunda Connection must not contain invisible characters, such as a zero-width space from a copy and paste");
	}

	const parsedBaseUrl = parseHttpUrl(cleanBaseUrl);
	if (!parsedBaseUrl) {
		throw new Error(INVALID_BASE_URL);
	}
	if (parsedBaseUrl.username || parsedBaseUrl.password) {
		throw new Error("The baseUrl of the Camunda Connection must not contain a user name or a password. The API key belongs in the apiKey field");
	}
	if (/[?#]/.test(cleanBaseUrl)) {
		throw new Error("The baseUrl of the Camunda Connection must not contain a query string (?) or a fragment (#)");
	}
	if (DOT_SEGMENT.test(cleanBaseUrl.replace(SCHEME_AND_AUTHORITY, ""))) {
		throw new Error("The baseUrl of the Camunda Connection must not contain \".\" or \"..\" path segments");
	}

	const basePath = trimTrailingSlashes(parsedBaseUrl.pathname);
	if (FULL_WEBHOOK_URL_PATH.test(basePath)) {
		throw new Error("The baseUrl of the Camunda Connection looks like a full webhook URL. Remove /inbound/<Webhook ID> from it and enter the Webhook ID in the Start Process Node");
	}

	const cleanWebhookId = typeof webhookId === "string" ? webhookId.trim() : "";
	if (!cleanWebhookId) {
		throw new Error("The Webhook ID of the Start Process Node is missing");
	}
	if (INVISIBLE_CHARACTERS.test(cleanWebhookId)) {
		throw new Error("The Webhook ID of the Start Process Node must not contain invisible characters, such as a zero-width space from a copy and paste");
	}
	if (cleanWebhookId.indexOf("/") !== -1) {
		throw new Error("The Webhook ID of the Start Process Node must not contain a slash. Enter only the last part of the webhook URL, after /inbound/");
	}

	let encodedWebhookId: string;
	try {
		encodedWebhookId = encodeURIComponent(cleanWebhookId);
	} catch (error) {
		// A lone surrogate (half of a character) can't be encoded.
		throw new Error("The Webhook ID of the Start Process Node contains a character that can't be used in a URL");
	}
	if (encodedWebhookId === "." || encodedWebhookId === "..") {
		throw new Error("The Webhook ID of the Start Process Node must not be \".\" or \"..\"");
	}

	const inboundPath = `${basePath}/inbound/${encodedWebhookId}`;
	const inboundUrl = `${parsedBaseUrl.origin}${inboundPath}`;

	// Post-condition (defence in depth): axios parses the returned string again, and that has to give the same origin and
	// the same path. Today only the parse failure is reachable: a few host names with a non-ASCII label that contains "xn-"
	// are accepted by the first parse but not by the second one on Node 24. The origin and path comparisons are there for
	// parser differences between Node versions (Node 22 leaves some dot segments in a path that its second parse resolves,
	// which is now stopped earlier by the dot segment check).
	const reparsedUrl = parseHttpUrl(inboundUrl);
	if (!reparsedUrl || reparsedUrl.origin !== parsedBaseUrl.origin || reparsedUrl.pathname !== inboundPath) {
		throw new Error(INVALID_BASE_URL);
	}

	return inboundUrl;
};
