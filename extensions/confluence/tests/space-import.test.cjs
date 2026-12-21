const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Client } = require("../build/client");
const { getSpacePages } = require("../build/knowledge-connectors/helper/space");

const gateway =
	"https://api.atlassian.com/ex/confluence/11111111-2222-4333-8444-555555555555";
const site = "https://example.atlassian.net";
const space = { id: "77", key: "HR" };
const lookup = { results: [space] };
const page = (id) => ({
	id: String(id),
	title: `Page ${id}`,
	status: "current",
	spaceId: space.id,
});

function inventory(t, responses, domain = gateway) {
	const client = new Client({
		domain,
		email: "mock@example.test",
		key: "dummy-secret",
	});
	const urls = [];
	t.mock.method(globalThis, "fetch", async (url, options) => {
		const value = responses[urls.length];
		urls.push(new URL(url));
		if (options.method !== "GET" || value === undefined)
			throw new Error("Unexpected request");
		return value instanceof Response ? value : Response.json(value);
	});
	return { urls, read: (key) => getSpacePages(client, key) };
}

test("space import follows cursors on the configured gateway at every depth and deduplicates all pages", async (t) => {
	const batch = Array.from({ length: 250 }, (_, i) => page(i + 1));
	const { read, urls } = inventory(t, [
		{ results: [], _links: { next: "?keys=OTHER&cursor=space" } },
		{ ...lookup, _links: { base: `${site}/wiki` } },
		Response.json(
			{ results: batch },
			{
				headers: {
					link: '<https://other.invalid/?status=archived&cursor=one%2Btwo>; rel="next"',
				},
			},
		),
		{ results: [page(250), page(251)], _links: { next: "?cursor=last" } },
		{ results: [page(252)], total: 252 },
	]);
	const pages = await read(" hr ");
	assert.equal(pages.length, 252);
	assert.deepEqual(pages[0], {
		id: "1",
		title: "Page 1",
		spaceId: space.id,
		site,
	});
	assert.deepEqual(pages.slice(-2), [
		{ id: "251", title: "Page 251", spaceId: space.id, site },
		{ id: "252", title: "Page 252", spaceId: space.id, site },
	]);
	assert.deepEqual(
		urls.map((u) => u.searchParams.get("cursor")),
		[null, "space", null, "one+two", "last"],
	);
	const spaces = `${gateway}/wiki/api/v2/spaces`;
	for (const url of urls.slice(0, 2)) {
		assert.equal(url.origin + url.pathname, spaces);
		assert.deepEqual(url.searchParams.getAll("keys"), ["hr"]);
	}
	for (const url of urls.slice(2)) {
		assert.equal(url.origin + url.pathname, `${spaces}/77/pages`);
		assert.equal(url.searchParams.get("status"), "current");
		assert.equal(url.searchParams.get("depth"), "all");
		assert.equal(url.searchParams.get("limit"), "250");
	}
});

test("space keys are validated before any HTTP request", async (t) => {
	const { read, urls } = inventory(t, []);
	for (const key of [
		undefined,
		null,
		123,
		["HR"],
		"",
		"  ",
		"HR,IT",
		"HR,",
		"HR IT",
		site,
		"HR&keys=IT",
		"HR/IT",
		"A".repeat(256),
	])
		await assert.rejects(read(key), /one Confluence Space Key/);
	assert.equal(urls.length, 0);
});

for (const key of ["DOC_2-EN", "~712020:abc-123"]) {
	test(`direct site resolves a single imported or personal space key ${key}`, async (t) => {
		const { read, urls } = inventory(
			t,
			[
				{ results: [{ ...space, key }] },
				{
					results: [{ ...page(1), _links: { webui: `${site}/wiki/pages/1` } }],
				},
			],
			site,
		);
		assert.deepEqual(await read(key), [
			{ id: "1", title: "Page 1", spaceId: space.id, site },
		]);
		assert.equal(urls[0].origin, site);
		assert.deepEqual(urls[0].searchParams.getAll("keys"), [key]);
	});
}

test("gateway, insecure and unrelated listing links never supply a citation site", async (t) => {
	const { read } = inventory(t, [
		{
			results: [
				{ ...space, _links: { webui: "https://user@example.atlassian.net" } },
			],
			_links: { base: gateway },
		},
		{
			results: [
				{ ...page(1), _links: { webui: `${site}.invalid/wiki/pages/1` } },
			],
			_links: { base: "http://example.atlassian.net/wiki" },
		},
	]);
	assert.deepEqual(await read("HR"), [
		{ id: "1", title: "Page 1", spaceId: space.id },
	]);
});

for (const [name, response, error] of [
	["unavailable", { results: [] }, /accessible space/],
	["wrong key", { results: [{ ...space, key: "IT" }] }, /mismatched/],
	["invalid ID", { results: [{ ...space, id: "bad" }] }, /space ID/],
	["ambiguous", { results: [space, { ...space, id: "78" }] }, /more than one/],
	["incomplete", { ...lookup, hasMore: true }, /Incomplete Confluence listing/],
]) {
	test(`space lookup stops before page listing when ${name}`, async (t) => {
		const { read, urls } = inventory(t, [response]);
		await assert.rejects(read("HR"), error);
		assert.equal(urls.length, 1);
	});
}

for (const [name, response, error] of [
	["empty", { results: [] }, /No current pages/],
	["invalid ID", { results: [{ ...page(1), id: "abc" }] }, /page ID/],
	["missing title", { results: [{ ...page(1), title: " " }] }, /title/],
	[
		"wrong space",
		{ results: [{ ...page(1), spaceId: "100" }] },
		/selected Confluence space/,
	],
	[
		"archived",
		{ results: [{ ...page(1), status: "archived" }] },
		/current pages/,
	],
	["folder", { results: [{ ...page(1), type: "folder" }] }, /current pages/],
	[
		"missing continuation",
		{ results: [page(1)], totalSize: 2 },
		/Incomplete Confluence listing/,
	],
	[
		"unconfirmed final batch",
		{ results: [page(1)], limit: 1 },
		/Incomplete Confluence listing/,
	],
]) {
	test(`space inventory rejects ${name}`, async (t) => {
		const { read } = inventory(t, [lookup, response, response]);
		await assert.rejects(read("HR"), error);
	});
}

test("malformed duplicate on a later page invalidates the entire inventory", async (t) => {
	const { read } = inventory(t, [
		lookup,
		{ results: [page(1)], _links: { next: "?cursor=next" } },
		{ results: [{ ...page(1), title: null }] },
	]);
	await assert.rejects(read("HR"), /title/);
});

test("a failed continuation exposes no cursor, credentials or provider body", async (t) => {
	const { read } = inventory(t, [
		lookup,
		{ results: [page(1)], _links: { next: "?cursor=sensitive" } },
		new Response("private response", { status: 403 }),
	]);
	await assert.rejects(read("HR"), (error) => {
		assert.equal(error.httpStatus, 403);
		assert.doesNotMatch(
			error.message,
			/sensitive|dummy-secret|mock@example|private response/,
		);
		return true;
	});
});
