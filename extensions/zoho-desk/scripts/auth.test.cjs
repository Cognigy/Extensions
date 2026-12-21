const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const {
	getAccessToken, isZohoHttpStatus, normalizeConnection, resolveZohoOrganization, serializeZohoError, zohoDeskRequest
} = require("../build/helpers/zohoDeskClient.js");
const { ZohoValidationError } = require("../build/helpers/zohoErrors.js");

const connection = key => ({ clientId: "test-client", clientSecret: "test-secret", refreshToken: key, dataCenter: "eu" });
const read = { method: "GET", path: "/articles" };
const write = { method: "POST", path: "/tickets", data: { subject: "hello" } };
const grant = (token = "mock-access", ttl = 3600) => [200, { access_token: token, expires_in: ttl }];
const org = [200, { data: [{ id: "123" }] }];
const invalid = [401, { errorCode: "INVALID_OAUTH", message: "private" }];
const tokenUrl = "https://accounts.zoho.eu/oauth/v2/token";
const orgUrl = "https://desk.zoho.eu/api/v1/organizations";
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function mockHttp(t, handler) {
	const original = axios.defaults.adapter;
	t.after(() => { axios.defaults.adapter = original; });
	const calls = [];
	axios.defaults.adapter = async config => {
		calls.push(config);
		const [status, data, headers = {}] = await handler(config, calls.length);
		const response = { status, data, headers, config };
		if (status >= 300) throw Object.assign(new Error("masked transport message"), { response, config });
		return response;
	};
	return calls;
}

test("one OAuth and organization request serve concurrent node and knowledge calls and later warm executions", async t => {
	const config = connection("shared");
	const calls = mockHttp(t, async req => {
		await nextTurn();
		if (req.url === tokenUrl) return grant();
		if (req.url === orgUrl) return org;
		return [200, { id: req.url.split("/").pop() }];
	});
	const results = await Promise.all(Array.from({ length: 64 }, (_, n) =>
		zohoDeskRequest({ ...config }, { ...read, path: "/articles/" + n })));
	assert.deepEqual(results.map(item => item.id), Array.from({ length: 64 }, (_, n) => String(n)));
	assert.equal(await getAccessToken(config), "mock-access");
	assert.deepEqual(await resolveZohoOrganization({ ...config, orgId: "auto" }), { orgId: "123", dataCenter: "eu" });
	assert.equal(calls.filter(r => r.url === tokenUrl).length, 1);
	assert.equal(calls.filter(r => r.url === orgUrl).length, 1);
	assert.equal(calls.length, 66);
	assert.equal(calls[0].headers.get("Authorization"), undefined);
	assert.equal(new URLSearchParams(calls[0].data).get("refresh_token"), "shared");
	for (const request of calls) {
		assert.equal(request.maxRedirects, 0);
		assert.ok(request.signal && request.timeout > 0 && request.timeout <= 8000);
	}
	for (const request of calls.slice(2)) {
		assert.equal(request.headers.get("Authorization"), "Zoho-oauthtoken mock-access");
		assert.equal(request.headers.get("orgId"), "123");
	}
});

test("separate credential generations and data centers never exchange tokens, explicit org IDs stay per request", async t => {
	const config = connection("isolated");
	const calls = mockHttp(t, (req, n) => {
		if (req.url.endsWith("/token")) return grant("mock-" + n);
		if (req.url === orgUrl) return org;
		return [200, { orgId: req.headers.get("orgId") }];
	});
	const variants = [config, { ...config, dataCenter: "com" }, { ...config, clientId: "other" },
		{ ...config, clientSecret: "rotated" }, { ...config, refreshToken: "rotated" }];
	const tokens = await Promise.all(variants.map(getAccessToken));
	assert.equal(new Set(tokens).size, variants.length);
	assert.equal(calls[1].url, "https://accounts.zoho.com/oauth/v2/token");
	const ids = await Promise.all(["abc", "xyz", undefined, "auto"].map(async orgId =>
		(await zohoDeskRequest({ ...config, orgId }, read)).orgId));
	assert.deepEqual(ids, ["abc", "xyz", "123", "123"]);
	assert.equal(calls.filter(r => r.url === orgUrl).length, 1);
	assert.equal(calls.filter(r => r.url.endsWith("/token")).length, variants.length);
	assert.ok(calls.filter(r => r.url.endsWith("/articles")).every(r =>
		r.headers.get("Authorization") === "Zoho-oauthtoken " + tokens[0]));
});

test("token renewal coalesces before expiry and rediscovery follows the grant", async t => {
	const config = connection("expiry");
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	let grants = 0;
	const calls = mockHttp(t, req => req.url === tokenUrl ? grant("access-" + ++grants, "3600") : org);
	await resolveZohoOrganization(config);
	now += 3539999;
	assert.equal(await getAccessToken(config), "access-1");
	now++;
	await Promise.all(Array.from({ length: 20 }, () => resolveZohoOrganization(config)));
	assert.equal(grants, 2);
	assert.equal(calls.filter(r => r.url === orgUrl).length, 2);
});

test("a late invalid-token 401 cannot evict a newer grant", async t => {
	const config = { ...connection("late401"), orgId: "123" };
	let grants = 0;
	let release;
	const delay = new Promise(resolve => { release = resolve; });
	const calls = mockHttp(t, async req => {
		if (req.url === tokenUrl) return grant("access-" + ++grants);
		if (req.headers.get("Authorization") === "Zoho-oauthtoken access-1") {
			if (req.url.endsWith("slow")) await delay;
			return invalid;
		}
		return [200, { id: "ok" }];
	});
	const slow = zohoDeskRequest(config, { ...read, path: "/articles/slow" });
	await nextTurn();
	assert.equal((await zohoDeskRequest(config, read)).id, "ok");
	release();
	assert.equal((await slow).id, "ok");
	assert.equal(grants, 2);
	assert.equal(calls.length, 6);
});

test("a refreshed read cannot cross organization boundaries", async t => {
	let lookups = 0;
	const calls = mockHttp(t, req => {
		if (req.url === tokenUrl) return grant();
		if (req.url === orgUrl) return [200, { data: [{ id: ++lookups === 1 ? "111" : "222" }] }];
		return invalid;
	});
	await assert.rejects(zohoDeskRequest(connection("org-changed"), read), { errorCode: "OAUTH_ORG_MISMATCH" });
	assert.equal(lookups, 2);
	assert.deepEqual(calls.filter(r => r.url.endsWith("/articles")).map(r => r.headers.get("orgId")), ["111"]);
});

test("one invalid-token retry for reads only, no retries on wrong scope, permissions or throttling", async t => {
	for (const [status, code, count] of [[401, "INVALID_OAUTH", 2], [401, "SCOPE_MISMATCH", 1],
		[403, "FORBIDDEN", 1], [429, "THRESHOLD_EXCEEDED", 1]]) {
		const config = { ...connection("read-" + code), orgId: "123" };
		const calls = mockHttp(t, req => req.url === tokenUrl ? grant() : [status, { errorCode: code }]);
		await assert.rejects(zohoDeskRequest(config, read), error => isZohoHttpStatus(error, status));
		assert.equal(calls.filter(req => req.method === "get").length, count);
		assert.equal(calls.filter(req => req.url === tokenUrl).length, count);
	}
});

test("writes never replay and uncertain dispatches carry a reconciliation warning", async t => {
	for (const [index, response] of [invalid, [429, {}], [503, {}], [200, "<html>private</html>"], null].entries()) {
		const config = { ...connection("write-" + index), orgId: "123" };
		const calls = mockHttp(t, req => {
			if (req.url === tokenUrl) return grant();
			if (!response) throw Object.assign(new Error("private"), { code: "ETIMEDOUT" });
			return response;
		});
		await assert.rejects(zohoDeskRequest(config, write), error => {
			const stored = serializeZohoError(error);
			assert.equal(stored.unconfirmed, index >= 2 ? true : undefined);
			assert.doesNotMatch(JSON.stringify(stored), /private/);
			return true;
		});
		assert.equal(calls.length, 2);
	}
});

test("throttling blocks fresh OAuth requests until Retry-After or the local rolling window ends", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const config = connection("retry");
	const calls = mockHttp(t, (_, n) => n === 1 ? [429, {}, { "retry-after": "120" }] : grant("short", 2));
	await assert.rejects(getAccessToken(config), { retryAfterSeconds: 120 });
	now += 119000;
	await assert.rejects(getAccessToken(config), { retryAfterSeconds: 1 });
	assert.equal(calls.length, 1);
	now += 1000;
	for (let i = 0; i < 9; i++) {
		assert.equal(await getAccessToken(config), "short");
		now += 2000;
	}
	await assert.rejects(getAccessToken(config), { status: 429 });
	assert.equal(calls.length, 10);
	now += 600000;
	assert.equal(await getAccessToken(config), "short");
});

test("OAuth client denial is distinct from throttling and rejected promises clear", async t => {
	const config = connection("denied");
	const calls = mockHttp(t, (_, n) => n === 1 ?
		[400, { error: "Access Denied", error_description: "Client not authorized" }] : grant());
	await assert.rejects(getAccessToken(config), error => {
		assert.equal(error.errorCode, "ACCESS_DENIED");
		assert.equal(error.retryAfterSeconds, undefined);
		assert.equal(error.status, 400);
		return true;
	});
	assert.equal(await getAccessToken(config), "mock-access");
	assert.equal(calls.length, 2);
});

test("OAuth payload-level throttle and failed refresh promises cannot cause retry storms", async t => {
	const config = connection("throttle-body");
	const calls = mockHttp(t, (_, n) => n === 1 ? [200, { error: "Access Denied", error_description: "Too many requests" }] :
		[400, "Access Denied: Maximum request limit reached for your account."]);
	await assert.rejects(getAccessToken(config), { retryAfterSeconds: 600 });
	await assert.rejects(getAccessToken(config), { status: 429 });
	await assert.rejects(getAccessToken(connection("throttle-page")), { retryAfterSeconds: 600 });
	assert.equal(calls.length, 2);
});

test("organization failures cannot masquerade as ticket misses or dispatch writes", async t => {
	const config = connection("org-fail");
	const calls = mockHttp(t, (req, n) => req.url === tokenUrl ? grant() : n === 2 ? [404, {}] :
		[200, { data: [{ id: "123", isDefault: true }, { id: "456", portalName: "private" }] }]);
	await assert.rejects(zohoDeskRequest(config, read), error => !isZohoHttpStatus(error, 404));
	await assert.rejects(zohoDeskRequest(config, write), /explicit Zoho organization ID/);
	assert.deepEqual(calls.map(r => r.url), [tokenUrl, orgUrl, orgUrl]);
});

test("incomplete or conflicting organization responses neither authorize writes nor poison the cache", async t => {
	const entry = { id: "999" };
	const pages = [
		{ data: [entry], hasMore: true },
		{ data: [entry], totalCount: 2 },
		{ data: [entry], error: "private" },
		{ data: [entry], errorCode: "INVALID_DATA" },
		{ data: [{ ...entry, error: "private" }] },
		{ data: [{ ...entry, success: false }] },
		{ data: [{ ...entry, errorMessage: "private" }] },
		{ data: [{ ...entry, errorCode: "INVALID_DATA" }] }
	];
	const config = connection("incomplete-discovery");
	let lookups = 0;
	const calls = mockHttp(t, req => {
		if (req.url === tokenUrl) return grant();
		if (req.url === orgUrl) return [200, pages[lookups++] || { ...org[1], hasMore: false }];
		return [200, { id: "ticket" }];
	});
	for (const _page of pages) {
		await assert.rejects(zohoDeskRequest(config, write), error => {
			assert.equal(error.stage, "organization");
			assert.doesNotMatch(JSON.stringify(serializeZohoError(error)), /private|999/);
			return true;
		});
	}
	assert.ok(calls.every(request => request.url === tokenUrl || request.url === orgUrl));
	assert.equal((await zohoDeskRequest(config, write)).id, "ticket");
	assert.equal(calls.at(-1).headers.get("orgId"), "123");
	assert.equal(calls.length, pages.length + 3);
});

for (const [stage, url] of [["oauth", tokenUrl], ["organization", orgUrl]]) {
	test(`the first waiter's deadline cannot cancel a shared ${stage} request`, async t => {
		const config = connection("first-timeout-" + stage);
		let now = Date.now();
		t.mock.method(Date, "now", () => now);
		const timers = [];
		t.mock.method(AbortSignal, "timeout", ms => {
			const controller = new AbortController();
			timers.push({ at: now + ms, controller });
			return controller.signal;
		});
		let release;
		const blocked = new Promise(resolve => { release = resolve; });
		const calls = mockHttp(t, async req => {
			if (req.url === url) await blocked;
			if (req.url === tokenUrl) return grant();
			if (req.url === orgUrl) return org;
			return [200, { id: "ok" }];
		});
		const first = zohoDeskRequest(config, { ...write, deadline: now + 1100 });
		await nextTurn();
		const second = zohoDeskRequest(config, read);
		const settled = Promise.allSettled([first, second]);
		await nextTurn();
		now += 1100;
		for (const { at, controller } of timers) {
			if (at <= now) controller.abort();
		}
		await nextTurn();
		// A later waiter still joins the pending operation after the initiator times out.
		const late = zohoDeskRequest(config, read);
		release();
		const [[a, b], [c]] = await Promise.all([settled, Promise.allSettled([late])]);
		assert.equal(a.status, "rejected");
		assert.equal(a.reason.stage, stage);
		assert.match(a.reason.message, /timed out/);
		assert.deepEqual(b, { status: "fulfilled", value: { id: "ok" } });
		assert.deepEqual(c, b);
		assert.equal(calls.filter(r => r.url === tokenUrl).length, 1);
		assert.equal(calls.filter(r => r.url === orgUrl).length, 1);
		assert.equal(calls.filter(r => r.url.endsWith("/articles")).length, 2);
		assert.ok(!calls.some(r => r.url.endsWith("/tickets")));
	});
}

test("single workflow deadline covers token, organization and write", async t => {
	const config = connection("budget");
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const calls = mockHttp(t, req => {
		now += 7600;
		return req.url === tokenUrl ? grant() : org;
	});
	await assert.rejects(zohoDeskRequest(config, { ...write, deadline: now + 15800 }), /Insufficient time/);
	assert.deepEqual(calls.map(r => r.url), [tokenUrl, orgUrl]);
});

test("regional origins, fixed headers and request paths are validated before authentication", async t => {
	const config = connection("origins");
	const calls = mockHttp(t, () => grant());
	for (const input of [{ accountsBaseUrl: "https://example.test" }, { apiBaseUrl: "https://example.test" },
		{ dataCenter: "constructor" }, { orgId: "invalid\nvalue" }]) {
		await assert.rejects(zohoDeskRequest({ ...config, ...input }, read), ZohoValidationError);
	}
	assert.equal(normalizeConnection({ ...config, dataCenter: " EU ", apiBaseUrl: "https://desk.zoho.eu/api/v1/" }).dataCenter, "eu");
	await assert.rejects(zohoDeskRequest(config, { ...read, headers: { orgId: "wrong" } }), ZohoValidationError);
	await assert.rejects(zohoDeskRequest(config, { ...read, path: "/tickets/.." }), ZohoValidationError);
	assert.equal(calls.length, 0);
});

test("204 is empty for flows, knowledge reads can require a complete HTTP 200 response", async t => {
	const config = { ...connection("strict"), orgId: "123" };
	mockHttp(t, (req, n) => req.url === tokenUrl ? grant() : n === 4 ? [206, { data: [] }] : [204, ""]);
	assert.equal(await zohoDeskRequest(config, read), null);
	for (const status of [204, 206]) {
		await assert.rejects(zohoDeskRequest(config, { ...read, expectedStatus: 200 }), { status });
	}
});

test("serialize only safe fields, never echo vendor, transport, or credential payloads", () => {
	const failure = serializeZohoError({ config: { headers: { Authorization: "private" } }, response: {
		status: 403, data: { errorCode: "FORBIDDEN", message: "private", details: "private", data: "private" }
	} });
	assert.deepEqual(failure, { error: { status: 403, errorCode: "FORBIDDEN", message: "Zoho Desk request failed." } });
	assert.doesNotMatch(JSON.stringify(serializeZohoError({ response: { data: { errorCode: "PRIVATE_VALUE" } } })), /PRIVATE/);
	assert.doesNotMatch(JSON.stringify(serializeZohoError(new Error("private"))), /private/);
	assert.equal(serializeZohoError(new ZohoValidationError("Ticket ID is required.")).error.message, "Ticket ID is required.");
});
