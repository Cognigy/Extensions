const assert = require("node:assert/strict");
const { test } = require("node:test");
const extension = require("../build/module").default;
const site = "https://example.atlassian.net";
const connection = { domain: site, email: "reader@example.test", key: "dummy" };
const find = (type) => extension.nodes.find((node) => node.type === type);
const field = (item, key) => item.fields.find((field) => field.key === key);
const body = `<p>${"Sample".repeat(1000)}</p>`;
function page(id) {
	return {
		id: String(id),
		title: `Page ${id}`,
		status: "current",
		type: "page",
		body: { storage: { value: body, representation: "storage" } },
		_links: { webui: `/spaces/DOC/pages/${id}/Title` },
	};
}

test("the 6.0 extension, connection, connector and flow identifiers are stable", () => {
	assert.equal(require("../package.json").name, "confluence");
	assert.equal(extension.options.label, "Confluence");
	const [secret] = extension.connections;
	assert.equal(secret.type, "confluence");
	assert.equal(secret.label, "Confluence Connection");
	assert.deepEqual(
		secret.fields.map((f) => f.fieldName),
		["domain", "email", "key"],
	);
	const [knowledge] = extension.knowledge;
	assert.equal(knowledge.type, "confluenceConnector");
	assert.equal(knowledge.label, "Confluence");
	assert.equal(
		field(knowledge, "connection").params.connectionType,
		"confluence",
	);
	assert.equal(field(knowledge, "useCloudGateway").defaultValue, false);
	assert.equal(field(knowledge, "descendants").defaultValue, true);
	assert.deepEqual(field(knowledge, "sourceTags").defaultValue, ["confluence"]);
	for (const [type, name, key] of [
		["search", "Search", "confluence.result"],
		["getAllPages", "Get All Pages", "confluence.pages"],
	]) {
		const node = find(type);
		assert.equal(node.defaultLabel, name);
		assert.equal(field(node, "storeLocation").defaultValue, "input");
		assert.equal(field(node, "inputKey").defaultValue, key);
		assert.equal(field(node, "contextKey").defaultValue, key);
	}
});

test("saved Search keeps the original batch and HTML, with a separate continuation cursor", async (t) => {
	const response = {
		results: Array.from({ length: 7 }, (_, index) => page(index + 1)),
		_links: { next: "?cursor=next" },
		start: 0,
	};
	const requests = [];
	t.mock.method(globalThis, "fetch", async (url) => {
		requests.push(new URL(url));
		return Response.json(response);
	});
	const writes = [];
	await find("search").function({
		config: {
			connection,
			query: "A & B",
			storeLocation: "input",
			inputKey: "saved.results",
		},
		cognigy: { api: { addToInput: (...args) => writes.push(args) } },
	});
	assert.deepEqual(writes, [
		[
			"saved.results",
			{ ...response, _links: { next: "" }, nextCursor: "next" },
		],
	]);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].pathname, "/wiki/rest/api/content/search");
	assert.equal(
		requests[0].searchParams.get("cql"),
		'type=page and text~"A & B" order by id asc',
	);
	assert.equal(requests[0].searchParams.get("expand"), "body.storage");
	assert.equal(requests[0].searchParams.has("limit"), false);
});

test("saved Get All Pages keeps HTML and Context output across same-site pagination", async (t) => {
	const requests = [];
	t.mock.method(globalThis, "fetch", async (url) => {
		requests.push(new URL(url));
		return Response.json(
			requests.length === 1
				? {
						results: [page(1), page(2)],
						_links: {
							next: "https://other.invalid/bad?start=2&spacekey=OTHER",
						},
					}
				: { results: [page(2), page(3), page(4), page(5), page(6)] },
		);
	});
	const writes = [];
	await find("getAllPages").function({
		config: {
			connection,
			space: "DOC",
			storeLocation: "context",
			contextKey: "saved.pages",
		},
		cognigy: { api: { addToContext: (...args) => writes.push(args) } },
	});
	assert.deepEqual(
		requests.map((url) => url.searchParams.get("start")),
		["0", "2"],
	);
	for (const url of requests) {
		assert.equal(url.origin + url.pathname, `${site}/wiki/rest/api/content`);
		assert.equal(url.searchParams.get("type"), "page");
		assert.equal(url.searchParams.get("spacekey"), "DOC");
		assert.equal(url.searchParams.get("expand"), "body.storage");
	}
	const expected = Array.from({ length: 6 }, (_, index) => ({
		id: String(index + 1),
		title: `Page ${index + 1}`,
		status: "current",
		type: "page",
		webLink: `${site}/wiki/spaces/DOC/pages/${index + 1}`,
		htmlBody: body,
	}));
	assert.deepEqual(writes, [["saved.pages", expected, "simple"]]);
});

for (const type of ["search", "getAllPages"]) {
	test(`saved ${type} respects the UTF-8 output limit`, async (t) => {
		const item = page(1);
		item.body.storage.value = "🌷".repeat(120000);
		t.mock.method(globalThis, "fetch", async () =>
			Response.json({ results: [item] }),
		);
		const writes = [];
		await find(type).function({
			config: {
				connection,
				...(type === "search" ? { query: "demo" } : { space: "DOC" }),
			},
			cognigy: { api: { addToInput: (...args) => writes.push(args) } },
		});
		const [[key, value]] = writes;
		assert.equal(
			key,
			type === "search" ? "confluence.result" : "confluence.pages",
		);
		assert.equal((value.results ?? value)[0].contentTruncated, true);
		assert.ok(Buffer.byteLength(JSON.stringify(value)) <= 450000);
	});
}

test("an existing connector needs no Domain, discovery or migration of page IDs", async (t) => {
	const requests = [];
	t.mock.method(globalThis, "fetch", async (url) => {
		requests.push(url);
		return Response.json(page(17));
	});
	const upserts = [];
	const removed = [];
	await extension.knowledge[0].function({
		config: {
			connection: { email: connection.email, key: connection.key },
			confluenceUrl: `${site}/wiki/spaces/DOC/pages/17`,
			descendants: false,
			sourceTags: ["original"],
		},
		sources: [{ knowledgeSourceId: "saved", externalIdentifier: "17" }],
		api: {
			upsertKnowledgeSource: async (item) => {
				upserts.push(item);
				return null;
			},
			deleteKnowledgeSource: async (item) => {
				removed.push(item);
			},
		},
	});
	assert.deepEqual(requests, [
		`${site}/wiki/api/v2/pages/17`,
		`${site}/wiki/api/v2/pages/17?body-format=storage`,
	]);
	assert.equal(upserts.length, 2);
	assert.match(upserts[0].description, /Incomplete/);
	assert.doesNotMatch(upserts[1].description, /Incomplete/);
	assert.equal(
		upserts[0].contentHashOrTimestamp,
		upserts[1].contentHashOrTimestamp,
	);
	assert.equal(upserts[0].externalIdentifier, "17");
	assert.deepEqual(upserts[0].tags, ["original"]);
	assert.deepEqual(removed, []);
});
