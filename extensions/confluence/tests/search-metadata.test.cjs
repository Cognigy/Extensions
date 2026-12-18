const { test } = require("node:test");
const assert = require("node:assert/strict");
const extension = require("../build/module").default;
const connection = {
	domain: "https://example.atlassian.net",
	email: "reader@example.test",
	key: "dummy",
};
const page = {
	id: "1",
	title: "Guide",
	status: "current",
	type: "page",
	spaceId: "19",
};

const search = extension.nodes.find((n) => n.type === "search");
async function run(config, method = "addToInput") {
	const output = {};
	await search.function({
		cognigy: {
			api: {
				[method]: (key, value) => {
					output[key] = value;
				},
			},
		},
		config: { connection, query: "demo", ...config },
	});
	return {
		result: output["confluence.result"],
		debug: output["confluence.debug"],
	};
}

test("missing requested HTML marks the result, item and diagnostics", async (t) => {
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({ results: [page] }),
	);
	const { result, debug } = await run({
		debugMode: true,
		includeContent: true,
		contentFormat: "html",
		maxResults: 1,
	});
	assert.equal(debug.success, true);
	assert.equal(debug.truncated, true);
	assert.equal(result.truncated, true);
	assert.equal(result.results[0].contentTruncated, true);
});

test("saved Search handles missing HTML and a Link header without persisting CQL", async (t) => {
	t.mock.method(globalThis, "fetch", async (raw) =>
		Response.json(
			{ results: [page], _links: { self: raw } },
			{
				headers: { link: `<${raw}&cursor=next>; rel="next"` },
			},
		),
	);
	const { result } = await run({ query: "hidden-query" });
	assert.equal(result.nextCursor, "next");
	assert.equal(result.truncated, true);
	assert.equal(result.results[0].contentTruncated, true);
	assert.doesNotMatch(JSON.stringify(result), /hidden-query|cql=/i);
});

test("a truncated list cannot skip omitted results via a cursor", async (t) => {
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({
			results: [page, { ...page, id: "2", title: "A".repeat(450000) }],
			_links: { next: "?cursor=more" },
		}),
	);
	const { result } = await run({ contentFormat: "metadata", maxResults: 2 });
	assert.equal(result.results.length, 1);
	assert.equal(result.truncated, true);
	assert.equal(result.nextCursor, undefined);
	assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 450000);
});

test("metadata-only Search excludes query strings from Context", async (t) => {
	t.mock.method(globalThis, "fetch", async (raw) =>
		Response.json({
			results: [page],
			_links: { self: raw, next: `${raw}&cursor=example` },
		}),
	);
	const { result } = await run(
		{
			storeLocation: "context",
			query: "hidden-query",
			contentFormat: "metadata",
			maxResults: 1,
		},
		"addToContext",
	);
	assert.equal(result.results.length, 1);
	assert.doesNotMatch(JSON.stringify(result), /hidden-query|cql=/i);
});

test("Search strips nested CQL and passes the opaque cursor to the next request", async (t) => {
	const calls = [];
	t.mock.method(globalThis, "fetch", async (raw) => {
		calls.push(new URL(raw));
		return Response.json({
			results: [
				{
					...page,
					_links: { self: raw, webui: "/pages/1?query=private" },
					space: { _expandable: { label: raw } },
					body: { storage: { value: "literal ?#" } },
				},
			],
			cqlQuery: "private",
			_links: { self: raw, next: `${raw}&cursor=hello%2Bworld` },
		});
	});

	const config = { query: "private", contentFormat: "html", maxResults: 1 };
	const { result } = await run(config);
	assert.doesNotMatch(JSON.stringify(result), /private|cql=/i);
	assert.equal(result.results[0].body.storage.value, "literal ?#");
	assert.equal(result.nextCursor, "hello+world");
	await run({ ...config, cursor: result.nextCursor });
	assert.equal(calls[1].searchParams.get("cursor"), "hello+world");
	assert.equal(
		calls[0].searchParams.get("cql"),
		calls[1].searchParams.get("cql"),
	);
});
