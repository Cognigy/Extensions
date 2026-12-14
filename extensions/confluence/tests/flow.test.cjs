const assert = require("node:assert/strict");
const { test } = require("node:test");
const mod = require("../build/module").default;
const gateway =
	"https://api.atlassian.com/ex/confluence/11111111-2222-4333-8444-555555555555";
const site = "https://example.atlassian.net";
const connection = {
	domain: gateway,
	email: "user@example.test",
	key: "dummy-secret",
};
const mockResponse = (status, delay = "0") =>
	Response.json(
		{ message: "dummy-secret should not appear" },
		{ status, headers: { "retry-after": delay } },
	);
const page = (id) => ({
	id: String(id),
	title: "Title " + id,
	_links: { webui: "/spaces/A/pages/" + id },
});
const space = (id) => ({ id: String(id), key: "S" + id, name: "Space " + id });
async function execute(t, type, config, handler) {
	const writes = [];
	const urls = [];
	t.mock.method(globalThis, "fetch", async (u, opts) => {
		urls.push(new URL(u));
		return handler(urls.at(-1), urls.length, opts);
	});
	const api = {
		addToInput: (key, value) => writes.push({ store: "input", key, value }),
		addToContext: (key, value, mode) =>
			writes.push({ store: "context", key, value, mode }),
	};
	const node = mod.nodes.find(
		(n) => n.type === type[0].toLowerCase() + type.slice(1),
	);
	await node.function({
		config: { connection, debugMode: true, ...config },
		cognigy: { api },
	});
	assert.equal(writes.length, config.debugMode === false ? 1 : 2);
	const [{ value: result }, diag] = writes;
	const debug = diag?.value;
	if (debug) {
		assert.equal(diag.key, "confluence.debug");
		assert.equal(diag.store, writes[0].store);
		assert.equal(
			debug.responseBytes,
			Buffer.byteLength(JSON.stringify(result)),
		);
		assert.ok(debug.responseBytes <= 450000);
		assert.ok(debug.responseTimeMs >= 0);
		assert.doesNotMatch(
			JSON.stringify(debug),
			/dummy-secret|user@example|Title |bodyContent|password|hiddenText/,
		);
	}
	return { result, debug, writes, urls };
}
test("Get Page can include shared labels without retrieving the page body", async (t) => {
	const { result, urls } = await execute(
		t,
		"GetPage",
		{ page: "42", includeLabels: true },
		() =>
			Response.json({
				...page(42),
				labels: {
					results: [
						{ name: "abc", prefix: "my", id: "1" },
						{ name: "hr", prefix: "global", id: "2" },
					],
					meta: { hasMore: false },
				},
			}),
	);
	assert.deepEqual(result.labels, ["hr"]);
	assert.equal(
		urls[0].href,
		gateway + "/wiki/api/v2/pages/42?include-labels=true",
	);
});
test("eight nodes have unique types, valid forms, unchanged default storage and opt-in debug", () => {
	assert.equal(mod.connections[0].type, "confluence");
	assert.deepEqual(
		mod.connections[0].fields.map((f) => f.fieldName),
		["domain", "email", "key"],
	);
	assert.equal(mod.knowledge[0].type, "confluenceConnector");
	assert.equal(mod.nodes.length, 8);
	assert.equal(new Set(mod.nodes.map((n) => n.type)).size, 8);
	for (const n of mod.nodes) {
		const keys = n.fields.map((f) => f.key);
		assert.equal(
			n.fields.find((f) => f.key === "debugMode").defaultValue,
			false,
		);
		assert.equal(
			n.fields.find((f) => f.key === "connection").params.connectionType,
			"confluence",
		);
		const shown = n.form.flatMap((f) =>
			f.type === "section"
				? n.sections.find((s) => s.key === f.key).fields
				: f.key,
		);
		assert.deepEqual(keys.sort(), shown.sort());
	}
});
test("Inspect Tree finds parent folders in a space without reading page bodies", async (t) => {
	const { result, urls, writes } = await execute(
		t,
		"InspectTree",
		{ page: "123" },
		() =>
			Response.json({
				results: [
					{
						...page(1),
						parentId: "40",
						parentType: "folder",
						body: "private",
						authorId: "hiddenText",
					},
				],
			}),
	);
	assert.equal(
		urls[0].href,
		gateway + "/wiki/api/v2/spaces/123/pages?limit=100",
	);
	assert.equal(writes[0].key, "confluence.tree");
	assert.equal(result.results[0].parentType, "folder");
	assert.equal(result.results[0].parentId, "40");
	assert.doesNotMatch(JSON.stringify(result), /private|hiddenText/);
});
for (const kind of ["pages", "folder", "folders"]) {
	test(
		"Inspect Tree lists " +
			kind +
			" descendants using only the connection host",
		async (t) => {
			const { result, urls } = await execute(
				t,
				"InspectTree",
				{
					page:
						"https://other.example/wiki/spaces/X/" +
						kind +
						"/56/Name?secret=hiddenText",
					maxResults: 1,
				},
				() =>
					Response.json({
						results: [{ id: "44", title: "A", type: "folder", depth: 1 }],
						_links: { next: "?cursor=more" },
					}),
			);
			assert.equal(
				urls[0].href,
				gateway +
					"/wiki/api/v2/" +
					(kind === "pages" ? "pages" : "folders") +
					"/56/descendants?depth=5&limit=1",
			);
			assert.equal(result.results[0].type, "folder");
			assert.equal(result.nextCursor, "more");
			assert.equal(result.hasMore, true);
		},
	);
}
test("multi-space pages keep CQL, follow cursor, ignore remote authority, deduplicate", async (t) => {
	const { result, debug, urls, writes } = await execute(
		t,
		"GetAllPages",
		{ space: " A, B,A ", maxResults: 4, storeLocation: "context" },
		(_url, n) => {
			const results =
				n === 1 ? [page(1), page(2)] : n === 2 ? [page(2), page(3)] : [page(4)];
			return Response.json({
				results,
				_links: {
					base: site + "/wiki",
					next:
						n === 1
							? "https://other.invalid/rest/search?cursor=a%2Bb&cql=bad"
							: n === 2
								? "?cursor=more"
								: undefined,
				},
			});
		},
	);
	assert.equal(writes[0].mode, "simple");
	assert.equal(writes[0].key, "confluence.pages");
	assert.deepEqual(
		result.map((p) => p.id),
		["1", "2", "3", "4"],
	);
	assert.equal(result[1].webLink, site + "/wiki/spaces/A/pages/2");
	assert.deepEqual(
		urls.map((u) => u.searchParams.get("cursor")),
		[null, "a+b", "more"],
	);
	for (const url of urls) {
		assert.equal(
			url.origin + url.pathname,
			gateway + "/wiki/rest/api/content/search",
		);
		assert.equal(
			url.searchParams.get("cql"),
			'type=page and space in ("A", "B") order by id asc',
		);
		assert.equal(url.searchParams.has("start"), false);
	}
	assert.equal(debug.resultCount, 4);
	assert.deepEqual(debug.spaceKeys, ["A", "B"]);
	assert.equal(debug.hasMore, false);
});
test("single space works on direct domain with empty result and HTTP 200", async (t) => {
	const { debug, result, urls } = await execute(
		t,
		"GetAllPages",
		{
			space: "DOC",
			includeContent: false,
			connection: { ...connection, domain: site + "/" },
		},
		() => Response.json({ results: [] }),
	);
	assert.equal(
		urls[0].searchParams.get("cql"),
		'type=page and space="DOC" order by id asc',
	);
	assert.equal(urls[0].searchParams.get("limit"), "5");
	assert.deepEqual(result, []);
	assert.equal(debug.gatewayUsed, false);
	assert.equal(debug.httpStatus, 200);
	assert.equal(debug.success, true);
	assert.equal(debug.resultCount, 0);
});
for (const spaceKey of ["", ", ,", "  "])
	test(
		"Get All Pages rejects blank keys " + JSON.stringify(spaceKey),
		async (t) => {
			const { urls, debug, result } = await execute(t, "GetAllPages", {
				space: spaceKey,
			});
			assert.equal(urls.length, 0);
			assert.equal(debug.errorCategory, "configuration");
			assert.equal(debug.httpStatus, null);
			assert.match(result, /Space Keys/);
		},
	);
test("repeated page listing cursor raises a diagnostic error", async (t) => {
	const { debug, urls } = await execute(t, "GetAllPages", { space: "A" }, () =>
		Response.json({ results: [page(1)], _links: { next: "?cursor=a" } }),
	);
	assert.equal(debug.errorCategory, "pagination");
	assert.equal(urls.length, 2);
});
test("Debug stays separate from Search data and does not include CQL or page content", async (t) => {
	const { result, debug } = await execute(
		t,
		"Search",
		{ query: "hiddenText", includeContent: true, maxCharacters: 4 },
		() =>
			Response.json({
				results: [{ ...page(1), body: { storage: { value: "bodyContent" } } }],
				_links: { next: "?cursor=y" },
			}),
	);
	assert.equal(result.results[0].body.storage.value, "body");
	assert.equal(debug.hasMore, true);
	assert.equal(debug.truncated, true);
	assert.equal(debug.node, "Search");
});
test("Test Connection separates user, space and page permissions from actual visible results", async (t) => {
	const { result, debug, urls } = await execute(
		t,
		"TestConnection",
		{},
		(_, n) =>
			n === 1
				? Response.json({ accountId: "private-id", email: connection.email })
				: n === 2
					? Response.json({ results: [] })
					: mockResponse(403),
	);
	assert.deepEqual(
		urls.map((u) => u.href.slice(gateway.length)),
		[
			"/wiki/rest/api/user/current",
			"/wiki/api/v2/spaces?limit=1",
			"/wiki/api/v2/pages?limit=1",
		],
	);
	assert.equal(result.authenticated, true);
	assert.equal(result.success, false);
	assert.equal(result.checks.spaces.success, true);
	assert.equal(result.checks.spaces.visibleResult, false);
	assert.equal(result.checks.pages.errorCategory, "forbidden");
	assert.equal(debug.httpStatus, 403);
	assert.doesNotMatch(
		JSON.stringify(result),
		/user@example|private-id|dummy-secret/,
	);
});
test("anonymous API access does not confirm the service account", async (t) => {
	const { result } = await execute(t, "TestConnection", {}, (_, n) =>
		Response.json(n === 1 ? { type: "anonymous" } : { results: [{ id: "1" }] }),
	);
	assert.equal(result.authenticated, false);
	assert.equal(result.checks.pages.success, true);
});
test("all three connection checks can pass without an accessible page", async (t) => {
	const { result, debug } = await execute(t, "TestConnection", {}, (_, n) =>
		Response.json(n === 1 ? { accountId: "sample" } : { results: [] }),
	);
	assert.equal(result.success, true);
	assert.equal(result.checks.pages.visibleResult, false);
	assert.equal(debug.resultCount, 3);
});
test("Get Spaces follows Link, honors configured limit and exposes nextCursor", async (t) => {
	const { result, urls, debug } = await execute(
		t,
		"GetSpaces",
		{ maxResults: 2, cursor: "startHere" },
		(_, n) =>
			Response.json(
				{ results: [space(n)], _links: { base: site + "/wiki" } },
				{
					headers: {
						link: "</wiki/api/v2/spaces?cursor=c" + n + '>; rel="next"',
					},
				},
			),
	);
	assert.deepEqual(
		urls.map((u) => u.searchParams.get("cursor")),
		["startHere", "c1"],
	);
	assert.deepEqual(
		urls.map((u) => u.searchParams.get("limit")),
		["2", "1"],
	);
	assert.equal(result.nextCursor, "c2");
	assert.equal(result.hasMore, true);
	assert.equal(debug.hasMore, true);
	assert.deepEqual(result.results[0], {
		id: "1",
		key: "S1",
		name: "Space 1",
		webLink: site + "/wiki/spaces/S1/overview",
	});
});
test("default 25 spaces, disabled diagnostics and custom input destination", async (t) => {
	const { writes, result, urls } = await execute(
		t,
		"GetSpaces",
		{ debugMode: false, inputKey: "storage.spaces" },
		() => Response.json({ results: [] }),
	);
	assert.equal(writes[0].key, "storage.spaces");
	assert.equal(result.size, 0);
	assert.equal(urls[0].searchParams.get("limit"), "25");
});
test("Get Spaces limits are validated", async (t) => {
	const { urls, debug } = await execute(t, "GetSpaces", { maxResults: 101 });
	assert.equal(urls.length, 0);
	assert.equal(debug.errorCategory, "configuration");
});
test("Get Page via long URL, safe Unicode truncation and Context storage", async (t) => {
	const { result, debug, urls, writes } = await execute(
		t,
		"GetPage",
		{
			page: site + "/wiki/spaces/A/pages/123/Hello?unknown=1",
			includeContent: true,
			storeLocation: "context",
			contextKey: "selected",
		},
		() =>
			Response.json({
				...page(123),
				spaceId: "77",
				body: { storage: { value: "🌷".repeat(5001) } },
			}),
	);
	assert.equal(
		urls[0].href,
		gateway + "/wiki/api/v2/pages/123?body-format=storage",
	);
	assert.equal(result.webLink, site + "/wiki/spaces/A/pages/123");
	assert.equal(result.spaceId, "77");
	assert.equal(result.htmlBody, "🌷".repeat(5000));
	assert(debug.truncated);
	assert.equal(writes[0].key, "selected");
});
for (const input of ["123", site + "/wiki/pages/viewpage.action?pageId=123"])
	test("Get Page omits content by default " + input, async (t) => {
		const { result, urls } = await execute(t, "GetPage", { page: input }, () =>
			Response.json({
				...page(123),
				body: { storage: { value: "bodyContent" } },
			}),
		);
		assert.equal(urls[0].href, gateway + "/wiki/api/v2/pages/123");
		assert.equal(result.htmlBody, undefined);
	});
test("Very large single page stays below cap", async (t) => {
	const { result, debug } = await execute(
		t,
		"GetPage",
		{ page: "123", includeContent: true, maxCharacters: 450000 },
		() =>
			Response.json({
				...page(123),
				body: { storage: { value: "🌷".repeat(250000) } },
			}),
	);
	assert.equal(result.id, "123");
	assert.equal(debug.truncated, true);
});
for (const [status, category] of [
	[401, "authentication"],
	[403, "forbidden"],
	[404, "not_found"],
	[429, "rate_limit"],
	[502, "upstream"],
	[503, "upstream"],
	[504, "upstream"],
]) {
	test("HTTP " + status + " diagnostic and retry policy", async (t) => {
		const { result, debug, urls } = await execute(
			t,
			"GetPage",
			{ page: "123" },
			() => mockResponse(status),
		);
		assert.equal(urls.length, status >= 429 ? 3 : 1);
		assert.equal(debug.retryCount, urls.length - 1);
		assert.equal(debug.errorCategory, category);
		assert.equal(debug.httpStatus, status);
		assert.match(result, new RegExp("HTTP " + status));
		assert.doesNotMatch(result, /dummy-secret/);
	});
}
test("Retry-After beyond budget stops immediately", async (t) => {
	const { urls, debug } = await execute(t, "GetPage", { page: "123" }, () =>
		mockResponse(429, "900"),
	);
	assert.equal(urls.length, 1);
	assert.equal(debug.retryCount, 0);
});
test("Transient outage recovers, diagnostics count retries", async (t) => {
	const { urls, result, debug } = await execute(
		t,
		"GetPage",
		{ page: "123" },
		(_, n) => (n < 3 ? mockResponse(503) : Response.json(page(123))),
	);
	assert.equal(result.id, "123");
	assert.equal(urls.length, 3);
	assert.equal(debug.retryCount, 2);
	assert.equal(debug.success, true);
});
test("Network failure does not leak raw errors", async (t) => {
	const { debug, result } = await execute(t, "Search", { query: "foo" }, () => {
		throw new Error("dummy-secret");
	});
	assert.equal(debug.errorCategory, "network");
	assert.doesNotMatch(result, /dummy-secret/);
});
test("timeout is bounded, classified and never exposes the network exception", async (t) => {
	let ms;
	t.mock.method(AbortSignal, "timeout", (delay) => {
		ms = delay;
		return AbortSignal.abort();
	});
	const { debug } = await execute(
		t,
		"GetPage",
		{ page: "123" },
		(_, _n, options) => {
			options.signal.throwIfAborted();
		},
	);
	assert.equal(debug.errorCategory, "timeout");
	assert.equal(debug.httpStatus, null);
	assert(ms > 0 && ms <= 6000);
});
test("Identity scope may be unavailable even if other probes succeed", async (t) => {
	const { debug, result } = await execute(t, "TestConnection", {}, (_, n) =>
		n === 1 ? mockResponse(403) : Response.json({ results: [page(1)] }),
	);
	assert.equal(result.authenticated, null);
	assert.equal(result.checks.pages.success, true);
	assert.equal(debug.httpStatus, 403);
	assert.equal(debug.success, false);
});
test("A repeated cursor on Get Spaces cannot be passed to another execution", async (t) => {
	const { debug } = await execute(
		t,
		"GetSpaces",
		{ maxResults: 1, cursor: "abc" },
		() =>
			Response.json({ results: [space(1)], _links: { next: "?cursor=abc" } }),
	);
	assert.equal(debug.errorCategory, "pagination");
});
