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
const child = (id, type = "page") => ({
	id: String(id),
	type,
	title: `Item ${id}`,
	status: "current",
	spaceId: "55",
});
const attachment = {
	id: "att88",
	title: "New + file #2.pdf",
	pageId: "42",
	status: "current",
	mediaType: "application/pdf",
	fileSize: 0,
	createdAt: "2025-03-01T10:00:00Z",
	version: { number: 2, message: "private" },
};

async function execute(t, type, config, handler) {
	const calls = [];
	const writes = [];
	t.mock.method(globalThis, "fetch", async (url, opts) => {
		calls.push({ url: new URL(url), method: opts.method });
		return handler(calls.length);
	});
	const api = {
		addToInput: (key, value) => writes.push({ key, value }),
		addToContext: (key, value, mode) => writes.push({ key, value, mode }),
	};
	const node = mod.nodes.find((n) => n.type === `get${type}`);
	await node.function({
		config: { connection, page: "42", debugMode: true, ...config },
		cognigy: { api },
	});
	assert.equal(writes.length, config.debugMode === false ? 1 : 2);
	const [{ value: result }, diag] = writes;
	assert.doesNotMatch(
		JSON.stringify(writes),
		/dummy-secret|user@example|private/,
	);
	if (diag) {
		assert.equal(diag.key, "confluence.debug");
		assert.equal(diag.mode, writes[0].mode);
		assert.equal(
			diag.value.responseBytes,
			Buffer.byteLength(JSON.stringify(result)),
		);
		assert.ok(diag.value.responseBytes <= 450000);
	}
	for (const { method } of calls) assert.equal(method, "GET");
	return { writes, result, debug: diag?.value, urls: calls.map((c) => c.url) };
}

test("Child Pages counts only direct page children across batches, even with folders and duplicates", async (t) => {
	const batches = [
		[child(1, "folder"), child(2, "whiteboard")],
		[{ ...child(3), body: "private" }, child(4, "embed")],
		[child(3)],
		[child(5, "Page")],
	];
	const { result, debug, writes, urls } = await execute(
		t,
		"ChildPages",
		{
			page: `${site}/wiki/spaces/A/pages/42/Parent?token=private`,
			maxResults: 2,
			cursor: " first ",
		},
		(n) =>
			Response.json({
				results: batches[n - 1],
				_links: {
					next: `https://other.invalid/?token=private&cursor=c%2B${n}`,
				},
			}),
	);
	assert.equal(writes[0].key, "confluence.childPages");
	assert.deepEqual(
		urls.map((url) => url.searchParams.get("cursor")),
		["first", "c+1", "c+2", "c+3"],
	);
	assert.deepEqual(
		urls.map((url) => url.searchParams.get("limit")),
		["2", "2", "1", "1"],
	);
	for (const url of urls) {
		assert.equal(
			url.origin + url.pathname,
			`${gateway}/wiki/api/v2/pages/42/direct-children`,
		);
		assert.equal(url.searchParams.size, 2);
	}
	assert.deepEqual(result.results[0], {
		...child(3),
		parentId: "42",
		webLink: `${site}/wiki/pages/viewpage.action?pageId=3`,
	});
	assert.equal(result.results[1].id, "5");
	assert.equal(result.size, 2);
	assert.equal(result.hasMore, true);
	assert.equal(result.nextCursor, "c+4");
	assert.equal(debug.resultCount, 2);
	assert.equal(debug.hasMore, true);
});

test("Child Pages accepts a batch containing only a database and folder", async (t) => {
	const { result, urls } = await execute(t, "ChildPages", {}, () =>
		Response.json({
			results: [child(1, "database"), child(2, "folder")],
			total: 2,
		}),
	);
	assert.equal(
		urls[0].href,
		`${gateway}/wiki/api/v2/pages/42/direct-children?limit=25`,
	);
	assert.deepEqual(result, {
		results: [],
		size: 0,
		hasMore: false,
		nextCursor: null,
	});
});

test("Attachments stores metadata and local preview and download links without fetching files", async (t) => {
	const { result, debug, urls, writes } = await execute(
		t,
		"Attachments",
		{
			page: "https://other.invalid/wiki/pages/viewpage.action?pageId=42",
			storeLocation: "context",
			maxResults: 1,
		},
		() =>
			Response.json(
				{
					_links: { base: `${site}/wiki` },
					results: [
						{
							...attachment,
							body: "private",
							comment: "private",
							webuiLink: "https://other.invalid/private",
							downloadLink:
								"https://user:dummy-secret@bad.invalid/data?signature=private",
							_links: {
								download: "/download/attachments/42/test?token=private",
							},
						},
					],
				},
				{
					headers: {
						Link: '</wiki/api/v2/pages/42/attachments?cursor=n>; rel="next"',
					},
				},
			),
	);
	assert.equal(urls.length, 1);
	assert.equal(
		urls[0].href,
		`${gateway}/wiki/api/v2/pages/42/attachments?limit=1`,
	);
	assert.equal(writes[0].key, "confluence.attachments");
	assert.equal(writes[0].mode, "simple");
	assert.equal(result.nextCursor, "n");
	assert.equal(debug.resultCount, 1);
	assert.equal(debug.hasMore, true);
	assert.deepEqual(result.results[0], {
		...attachment,
		type: "attachment",
		version: 2,
		webLink: `${site}/wiki/pages/viewpageattachments.action?pageId=42&preview=%2F42%2F88%2FNew+%2B+file+%232.pdf`,
		downloadLink: `${site}/wiki/download/attachments/42/New%20%2B%20file%20%232.pdf`,
	});
});

test("Attachments follows Link headers on a direct connection and deduplicates results", async (t) => {
	const { result, urls, writes } = await execute(
		t,
		"Attachments",
		{
			connection: { ...connection, domain: site },
			debugMode: false,
			cursor: "resume",
			inputKey: "files",
		},
		(n) =>
			Response.json(
				{
					_links: { base: "https://other.atlassian.net/wiki" },
					results:
						n === 1
							? [attachment]
							: [attachment, { ...attachment, id: "att89" }],
				},
				{
					headers:
						n === 1
							? { Link: '<https://other.invalid/?cursor=next>; rel="next"' }
							: {},
				},
			),
	);
	assert.equal(writes[0].key, "files");
	assert.equal(result.size, 2);
	assert.equal(result.nextCursor, null);
	assert.ok(result.results[0].webLink.startsWith(`${site}/wiki/`));
	assert.deepEqual(
		urls.map((url) => url.href),
		[
			`${site}/wiki/api/v2/pages/42/attachments?cursor=resume&limit=25`,
			`${site}/wiki/api/v2/pages/42/attachments?limit=24&cursor=next`,
		],
	);
});

test("Gateway falls back to relative attachment links when no site is known", async (t) => {
	const { result } = await execute(t, "Attachments", {}, () =>
		Response.json({
			_links: { base: "https://example.atlassian.net@other.invalid/private" },
			results: [attachment],
		}),
	);
	assert.ok(result.results[0].webLink.startsWith("/wiki/"));
	assert.ok(result.results[0].downloadLink.startsWith("/wiki/"));
});

for (const type of ["ChildPages", "Attachments"]) {
	for (const config of [
		{ page: `${site}/wiki/folders/12` },
		{ maxResults: 101 },
		{ cursor: 9 },
	])
		test(`${type} rejects ${JSON.stringify(config)} before sending a request`, async (t) => {
			const { debug, urls } = await execute(t, type, config);
			assert.equal(urls.length, 0);
			assert.equal(debug.errorCategory, "configuration");
		});
	test(`${type} detects repeated cursors`, async (t) => {
		const { debug } = await execute(t, type, { cursor: "abc" }, () =>
			Response.json({ results: [], _links: { next: "?cursor=abc" } }),
		);
		assert.equal(debug.errorCategory, "pagination");
	});
	test(`${type} rejects more results than requested without a usable cursor`, async (t) => {
		const results =
			type === "Attachments"
				? [attachment, { ...attachment, id: "att89" }]
				: [child(1), child(2)];
		const { debug } = await execute(t, type, { maxResults: 1 }, () =>
			Response.json({ results }),
		);
		assert.equal(debug.errorCategory, "pagination");
	});
	test(`${type} reports denied access without returning partial results or error details`, async (t) => {
		const item = type === "Attachments" ? attachment : child(1);
		const { debug, result, urls } = await execute(t, type, {}, (n) =>
			n === 1
				? Response.json({ results: [item], _links: { next: "?cursor=next" } })
				: Response.json({ message: "private" }, { status: 403 }),
		);
		assert.equal(urls.length, 2);
		assert.equal(debug.errorCategory, "forbidden");
		assert.equal(debug.resultCount, 0);
		assert.equal(debug.httpStatus, 403);
		assert.match(result, /^\[forbidden\]/);
	});
	test(`${type} enforces serialized output limits`, async (t) => {
		const item = type === "Attachments" ? attachment : child(1);
		const { debug, result } = await execute(t, type, {}, () =>
			Response.json({ results: [{ ...item, title: "🌷".repeat(115000) }] }),
		);
		assert.equal(debug.errorCategory, "size");
		assert.match(result, /^\[size\]/);
	});
}
for (const [type, item, reason] of [
	["ChildPages", child(3, ""), "missing content type"],
	["ChildPages", child("invalid"), "nonnumeric page ID"],
	["Attachments", { ...attachment, pageId: "123" }, "mismatched page ID"],
	["Attachments", { ...attachment, fileSize: -1 }, "negative file size"],
	["Attachments", { ...attachment, title: ".." }, "invalid filename"],
]) {
	test(`${type} rejects metadata (${reason})`, async (t) => {
		const { debug } = await execute(t, type, {}, () =>
			Response.json({ results: [item] }),
		);
		assert.equal(debug.errorCategory, "invalid_response");
	});
}
