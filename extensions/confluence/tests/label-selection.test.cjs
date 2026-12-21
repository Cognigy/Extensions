const { test } = require("node:test");
const assert = require("node:assert/strict");
const connector = require("../build/module").default.knowledge[0];
const { makePdf } = require("./pdf-fixture.cjs");
const site = "https://example.atlassian.net";
const gateway =
	"https://api.atlassian.com/ex/confluence/11111111-2222-4333-8444-555555555555";
const search = "/wiki/rest/api/content/search";
const pages = "/wiki/api/v2/pages/";
const url = `${site}/wiki/spaces/DOC/pages/3`;
const saved = [
	{ externalIdentifier: "3", knowledgeSourceId: "parent" },
	{ externalIdentifier: "pdf:3:12", knowledgeSourceId: "old-pdf" },
];
const ref = (id) => ({
	id: String(id),
	title: `Test ${id}`,
	type: "page",
	status: "current",
});
const results = (...ids) => ({ results: ids.map(ref) });
test("connector field descriptions fit the Cognigy upload form", () => {
	for (const field of connector.fields) {
		assert.ok((field.description ?? "").length <= 200, field.key);
	}
});

function simulate(t, reply, confirm) {
	const calls = [],
		writes = [],
		chunks = [],
		deleted = [],
		state = new Map();
	t.mock.method(globalThis, "fetch", async (request, init) => {
		const u = new URL(request);
		if (u.pathname === "/_edge/tenant_info")
			return Response.json({
				cloudId:
					u.origin === site
						? new URL(gateway).pathname.split("/").pop()
						: "22222222-2222-4333-8444-555555555555",
			});
		const path = u.pathname.replace(new URL(gateway).pathname, "");
		calls.push({ path, u, params: u.searchParams });
		if (init.method !== "GET") throw Error("Unexpected request");
		if (path === "/wiki/api/v2/spaces")
			return Response.json({
				results: [{ id: "19", key: "DOC" }],
				_links: { base: `${site}/wiki` },
			});
		const recheck =
			path === search &&
			u.searchParams.get("cql").match(/\bid = (\d+) AND label /);
		if (
			recheck &&
			calls.some(
				(c) => c.path === pages + recheck[1] && c.params.has("body-format"),
			)
		) {
			const response = confirm
				? confirm(recheck[1], u.searchParams)
				: results(recheck[1]);
			return response instanceof Response ? response : Response.json(response);
		}
		const answer = reply(path, u.searchParams);
		if (answer instanceof Response) return answer;
		if (answer !== undefined) return Response.json(answer);
		if (path.startsWith(pages) && u.searchParams.has("body-format")) {
			const id = path.slice(pages.length);
			return Response.json({
				...ref(id),
				spaceId: "19",
				_links: { webui: `/spaces/DOC/pages/${id}` },
				body: { storage: { value: `<p>Article ${id}</p>` } },
				labels: {
					results: [
						{ id: "1", name: "B", prefix: "global" },
						{ id: "2", name: "other", prefix: "global" },
					],
					meta: { hasMore: false },
				},
			});
		}
		throw Error(`Unexpected route ${path}`);
	});
	const api = {
		async upsertKnowledgeSource(source) {
			if (source.description.startsWith("[Confluence]")) writes.push(source);
			const id = source.externalIdentifier;
			if (state.get(id) === source.contentHashOrTimestamp) return null;
			state.set(id, source.contentHashOrTimestamp);
			return { knowledgeSourceId: id };
		},
		async createKnowledgeChunk(chunk) {
			chunks.push(chunk);
		},
		async deleteKnowledgeSource(s) {
			deleted.push(s.knowledgeSourceId);
		},
	};
	const run = (options = {}, sources = []) =>
		connector.function({
			api,
			sources,
			config: {
				useCloudGateway: true,
				connection: {
					domain: gateway,
					email: "user@example.test",
					key: "mock-token",
				},
				spaceKey: "DOC",
				confluenceUrl: site,
				includePdfs: false,
				syncLabels: false,
				descendants: false,
				sourceTags: ["fixed"],
				...options,
			},
		});
	return { run, calls, writes, chunks, deleted };
}

test("filters are optional chips, missing and empty lists preserve the old API route", async (t) => {
	for (const key of ["includeLabels", "excludeLabels"]) {
		const field = connector.fields.find((f) => f.key === key);
		assert.equal(field.type, "chipInput");
		assert.deepEqual(field.defaultValue, []);
		assert.equal(field.params.required, false);
	}
	const h = simulate(t, (path) =>
		path === "/wiki/api/v2/spaces/19/pages" ? results(1) : undefined,
	);
	await h.run();
	await h.run({ includeLabels: [], excludeLabels: [] });
	assert.equal(h.calls.filter((c) => c.path === search).length, 0);
	assert.equal(h.chunks.length, 1);
});

for (const [title, options, where, ids] of [
	[
		"include",
		{ includeLabels: [" A ", "a", "b"] },
		'label IN ("a", "b")',
		[1, 2, 3],
	],
	[
		"exclude",
		{ excludeLabels: ["e", "g"] },
		'label NOT IN ("e", "g")',
		[1, 2, 5],
	],
	[
		"both",
		{ includeLabels: ["a", "b"], excludeLabels: ["e", "g"] },
		'label IN ("a", "b") AND label NOT IN ("e", "g")',
		[1, 2],
	],
	[
		"overlap",
		{ includeLabels: ["a", "b"], excludeLabels: ["a"] },
		'label IN ("a", "b") AND label NOT IN ("a")',
		[2],
	],
])
	test(
		"space CQL " +
			title +
			" preserves the server selection without local label reads",
		async (t) => {
			const h = simulate(t, (path) =>
				path === search ? results(...ids) : undefined,
			);
			await h.run(options);
			assert.equal(h.calls[1].path, search);
			assert.equal(
				h.calls[1].params.get("cql"),
				`type = page AND space = "DOC" AND ${where} ORDER BY id ASC`,
			);
			assert.equal(h.calls[1].params.has("expand"), false);
			assert.deepEqual(
				h.calls
					.filter((c) => c.path === search)
					.slice(1)
					.map((c) => c.params.get("cql")),
				ids.map(
					(id) =>
						`type = page AND space = "DOC" AND id = ${id} AND ${where} ORDER BY id ASC`,
				),
			);
			assert.deepEqual(
				h.calls.slice(2).map((c) => c.path),
				ids.map((id) => pages + id).concat(ids.map(() => search)),
			);
			assert.ok(
				h.calls.every(
					(c) =>
						c.u.href.startsWith(`${gateway}/wiki/`) &&
						!c.params.has("include-labels"),
				),
			);
			assert.deepEqual(
				h.writes.map((s) => s.externalIdentifier),
				ids.map(String),
			);
		},
	);

test("filtered tree retains matching child, imports its PDF and tags, removes previous parent and PDF", async (t) => {
	const h = simulate(t, (path) => {
		if (path === `${pages}3/descendants`) return results(2, 4);
		if (path === search) return results(2);
		if (path === `${pages}2/attachments`)
			return {
				results: [
					{
						id: "att31",
						title: "Public.pdf",
						version: { number: 1 },
						mediaType: "application/pdf",
					},
				],
			};
		if (path.endsWith("/att31/download"))
			return new Response(makePdf("Allowed file"));
	});
	const options = {
		spaceKey: "",
		confluenceUrl: url,
		descendants: true,
		maxDepth: 2,
		includeLabels: ["b"],
		excludeLabels: ["e"],
		includePdfs: true,
		syncLabels: true,
	};
	await h.run(options, saved);
	assert.equal(h.calls[0].params.get("depth"), "2");
	assert.match(
		h.calls[1].params.get("cql"),
		/id IN \(3,2,4\) AND label IN \("b"\) AND label NOT IN \("e"\)/,
	);
	assert.deepEqual(
		h.writes.map((s) => s.externalIdentifier),
		["2", "pdf:2:31"],
	);
	assert.ok(h.writes.every((s) => s.tags.join(",") === "fixed,b,other"));
	assert.deepEqual(h.deleted, ["parent", "old-pdf"]);
	assert.equal(h.chunks.length, 2);
	assert.ok(
		!h.calls.some(
			(c) => c.path === `${pages}3` || c.path.endsWith("3/attachments"),
		),
	);
	await h.run(options);
	assert.equal(h.chunks.length, 2);
});

test("a direct single-page import checks CQL before and after the content read", async (t) => {
	const h = simulate(t, (path) => (path === search ? results(3) : undefined));
	await h.run({
		connection: { domain: site, email: "user@example.test", key: "mock-token" },
		useCloudGateway: false,
		spaceKey: "",
		confluenceUrl: url,
		includeLabels: ["a"],
	});
	assert.deepEqual(
		h.calls.map((c) => c.path),
		[search, `${pages}3`, search],
	);
	assert.ok(h.calls.every((c) => c.u.origin === site));
	assert.match(h.calls[0].params.get("cql"), /id = 3 AND label IN \("a"\)/);
});

test("folder, multiple search requests and cursors keep the original gateway and filters", async (t) => {
	const ids = Array.from({ length: 51 }, (_, i) => i + 1);
	const h = simulate(t, (path, params) => {
		if (path.endsWith("/folders/3/descendants"))
			return {
				...results(...ids),
				results: [...results(...ids).results, { id: "999", type: "folder" }],
			};
		if (path === search) {
			if (params.has("cursor")) return results(2, 3);
			if (params.get("cql").includes("id = 51 ")) return results(51);
			return {
				...results(2),
				_links: { next: "https://other.invalid/?cursor=A%2BB&cql=bad" },
			};
		}
	});
	await h.run({
		spaceKey: "",
		confluenceUrl: url.replace("/pages/", "/folder/"),
		maxDepth: 1,
		excludeLabels: ["e"],
	});
	assert.equal(h.calls[0].params.get("depth"), "1");
	assert.deepEqual(
		h.calls.slice(1, 4).map((c) => c.path),
		[search, search, search],
	);
	assert.equal(h.calls[2].params.get("cursor"), "A+B");
	assert.equal(h.calls[1].params.get("cql"), h.calls[2].params.get("cql"));
	assert.ok(
		h.calls
			.slice(1, 4)
			.every(
				(c) =>
					c.u.href.startsWith(gateway) &&
					c.params.get("cql").includes('label NOT IN ("e")') &&
					!c.params.get("cql").includes("999"),
			),
	);
	assert.deepEqual(
		h.writes.map((s) => s.externalIdentifier),
		["2", "3", "51"],
	);
});

test("invalid labels cannot silently widen the query, even before gateway discovery", async (t) => {
	const h = simulate(t, () => undefined);
	for (const bad of [
		"a",
		[""],
		[null],
		["a,b"],
		["a b"],
		['a") OR type=page'],
		["a*"],
		["a\nb"],
	])
		await assert.rejects(
			h.run({ includeLabels: bad, connection: { domain: site } }),
			/label/i,
		);
	assert.equal(h.calls.length, 0);
	await assert.rejects(
		h.run({
			excludeLabels: ["x".repeat(6100)],
			spaceKey: "",
			confluenceUrl: url,
		}),
		/too long/,
	);
	assert.equal(h.calls.length, 0);
});

test("zero matches warns for a new connector and protects existing sources", async (t) => {
	const warn = t.mock.method(console, "warn", () => {});
	const h = simulate(t, () => results());
	await h.run({ includeLabels: ["unused"] });
	assert.equal(warn.mock.calls.length, 1);
	await assert.rejects(
		h.run({ includeLabels: ["unused"] }, saved),
		/Previous sources were retained/,
	);
	assert.deepEqual([h.writes, h.deleted], [[], []]);
});

for (const [title, first, second] of [
	["missing continuation", { ...results(1), hasMore: true }],
	["malformed result", { results: [{ ...ref(1), title: "" }] }],
	["archived page", { results: [{ ...ref(1), status: "archived" }] }],
	["wrong space", { results: [{ ...ref(1), space: { key: "OTHER" } }] }],
	["401", new Response(null, { status: 401 })],
	[
		"failed next",
		{ ...results(1), _links: { next: "?cursor=more" } },
		new Response(null, { status: 403 }),
	],
	[
		"repeated cursor",
		{ ...results(1), _links: { next: "?cursor=more" } },
		{ ...results(2), _links: { next: "?cursor=more" } },
	],
])
	test(`incomplete search stops before writes or cleanup: ${title}`, async (t) => {
		const h = simulate(t, (_, params) =>
			params.has("cursor") ? second : first,
		);
		await assert.rejects(h.run({ includeLabels: ["a"] }, saved));
		assert.deepEqual([h.writes, h.deleted], [[], []]);
		assert.ok(
			h.calls.every((c) => [search, "/wiki/api/v2/spaces"].includes(c.path)),
		);
	});

test("invalid ID in later batch prevents all source changes", async (t) => {
	const h = simulate(t, (path) =>
		path === search
			? results(2)
			: results(...Array.from({ length: 51 }, (_, i) => i + 1)),
	);
	await assert.rejects(
		h.run(
			{
				confluenceUrl: url,
				spaceKey: "",
				descendants: true,
				includeLabels: ["a"],
			},
			saved,
		),
		/Unexpected page/,
	);
	assert.deepEqual(
		h.calls.map((c) => c.path),
		[`${pages}3/descendants`, search, search],
	);
	assert.deepEqual([h.writes, h.deleted], [[], []]);
});

test("failed article still allows other filtered pages and skips cleanup", async (t) => {
	const h = simulate(t, (path) =>
		path === search
			? results(1, 2)
			: path === `${pages}1`
				? new Response(null, { status: 404 })
				: undefined,
	);
	await assert.rejects(
		h.run({ includeLabels: ["b"] }, saved),
		/Cleanup skipped/,
	);
	assert.deepEqual(
		h.writes.map((s) => s.externalIdentifier),
		["2"],
	);
	assert.deepEqual(h.deleted, []);
});
for (const reason of ["changed", "denied", "different page"]) {
	test(`confirm current CQL membership before writing and preserve siblings on ${reason}`, async (t) => {
		const h = simulate(
			t,
			(path) => (path === search ? results(3, 4) : undefined),
			(id) => {
				if (id === "4") return results(4);
				if (reason === "denied") return new Response("", { status: 403 });
				return reason === "changed" ? results() : results(4);
			},
		);
		await assert.rejects(
			h.run({ includeLabels: ["public"] }, saved),
			/Cleanup skipped.*page 3 selection recheck/,
		);
		assert.deepEqual(
			h.writes.map((s) => s.externalIdentifier),
			["4"],
		);
		assert.deepEqual(h.deleted, []);
	});
}
for (const text of ["", "Readable"]) {
	test(`recheck CQL after PDF extraction before ${text ? "indexing" : "removing the old copy"}`, async (t) => {
		let count = 0;
		const h = simulate(
			t,
			(path) => {
				if (path === search) return results(3);
				if (path.endsWith("/attachments"))
					return {
						results: [
							{ id: "att12", title: "safe.pdf", mediaType: "application/pdf" },
						],
					};
				if (path.endsWith("/download"))
					return new Response(makePdf(text), {
						headers: { "Content-Type": "application/pdf" },
					});
			},
			() => (++count === 1 ? results(3) : results()),
		);
		await assert.rejects(
			h.run({ includeLabels: ["public"], includePdfs: true }, saved),
			/Cleanup skipped.*PDF att12 selection recheck/,
		);
		assert.equal(count, 2);
		assert.deepEqual(
			h.writes.map((s) => s.externalIdentifier),
			["3"],
		);
		assert.deepEqual(h.deleted, []);
	});
}
for (const scenario of ["archived", "label changed", "different tenant"]) {
	test(`reject filtered page after selection when ${scenario}`, async (t) => {
		const h = simulate(
			t,
			(path) => {
				if (path === search) return results(3);
				if (path === `${pages}3`)
					return {
						...ref(3),
						status: scenario === "archived" ? "archived" : "current",
						body: { storage: { value: "<p>Text</p>" } },
						_links: {
							webui: "/spaces/DOC/pages/3",
							base:
								scenario === "different tenant"
									? "https://other.atlassian.net/wiki"
									: `${site}/wiki`,
						},
					};
			},
			() => (scenario === "label changed" ? results() : results(3)),
		);
		await assert.rejects(
			h.run(
				{
					spaceKey: "",
					confluenceUrl: url,
					includeLabels: ["published"],
					excludeLabels: ["internal"],
				},
				saved,
			),
			scenario === "label changed" ? /selection recheck/ : /read\/parse/,
		);
		assert.deepEqual([...h.writes, ...h.chunks, ...h.deleted], []);
	});
}
