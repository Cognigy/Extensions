const assert = require("node:assert/strict");
const { test } = require("node:test");
const connector = require("../build/module").default.knowledge[0];
const site = "https://example.atlassian.net";
const gateway =
	"https://api.atlassian.com/ex/confluence/11111111-2222-4333-8444-555555555555";
const page = (id) => ({ id: String(id), title: `Test ${id}`, type: "page" });
const detail = (
	id,
	path = `/spaces/X/pages/${id}`,
	body = "<p>Example</p>",
) => ({
	...page(id),
	status: "current",
	body: { storage: { value: body } },
	_links: { webui: path },
});
const previous = (id) => ({
	knowledgeSourceId: `old${id}`,
	externalIdentifier: String(id),
	chunkCount: 1,
	tags: [],
});
function scenario(t, options = {}) {
	const deleted = [],
		sources = [],
		chunks = [],
		urls = [];
	const config = {
		useCloudGateway: true,
		connection: {
			domain: gateway,
			email: "mock@example.test",
			key: "dummy-secret",
		},
		confluenceUrl: `${site}/wiki/spaces/X/folder/9`,
		descendants: true,
		sourceTags: ["tag"],
	};
	const api = {
		async upsertKnowledgeSource(source) {
			if (!source.description.startsWith("[Confluence]")) return null;
			sources.push(source);
			return { knowledgeSourceId: source.externalIdentifier };
		},
		async createKnowledgeChunk(chunk) {
			chunks.push(chunk);
		},
		async deleteKnowledgeSource({ knowledgeSourceId }) {
			deleted.push(knowledgeSourceId);
		},
		...options.api,
	};
	const run = (fetch, saved = [previous(88)], changes = {}) => {
		t.mock.method(globalThis, "fetch", async (u, opts) => {
			const url = new URL(u);
			if (url.pathname === "/_edge/tenant_info")
				return Response.json({
					cloudId: new URL(gateway).pathname.split("/").pop(),
				});
			urls.push(url);
			if (
				!url.href.startsWith(`${gateway}/wiki/`) ||
				!opts.signal ||
				opts.redirect !== "error"
			)
				throw new Error("unexpected request");
			const value = fetch(url, urls.length);
			return value instanceof Response ? value : Response.json(value);
		});
		return connector.function({
			api,
			sources: saved,
			config: { ...config, ...changes },
		});
	};
	return { deleted, sources, chunks, urls, run };
}
for (const [name, value] of [
	["empty import", { results: [] }],
	["missing results", {}],
	["malformed row", { results: [page(1), { id: "2", type: "page" }] }],
	["missing cursor from meta", { results: [page(1)], meta: { hasMore: true } }],
	["missing next", { results: [page(1)], hasMore: true }],
	["missing next and declared count", { results: [page(1)], totalSize: 4 }],
	["missing link with saturated batch", { results: [page(1)], limit: 1 }],
	[
		"malformed next",
		{ results: [page(1)], _links: { next: "/wiki/no-cursor" } },
	],
	["repeated next", { results: [page(1)], _links: { next: "?cursor=a" } }],
	["wrong response size", { results: [page(1)], size: 2 }],
	["only non-page items", { results: [{ type: "folder", id: "42" }] }],
]) {
	test(`no cleanup on ${name}`, async (t) => {
		const { run, deleted, sources } = scenario(t);
		await assert.rejects(
			run(() => value),
			/Empty Confluence import|Incomplete Confluence listing|Expected a Confluence|Missing descendant/,
		);
		assert.deepEqual(deleted, []);
		assert.deepEqual(sources, []);
	});
}
test("a genuinely empty first import needs no cleanup", async (t) => {
	const { run, deleted } = scenario(t);
	await run(() => ({ results: [] }), []);
	assert.deepEqual(deleted, []);
});
test("deduplicate all descendant batches before importing, clean only after writes", async (t) => {
	const { run, sources, deleted, chunks, urls } = scenario(t);
	await run((_url, n) => {
		if (n === 1)
			return Response.json(
				{ results: [page(1)] },
				{
					headers: {
						link: '</wiki/api/v2/folders/9/descendants?cursor=abc>; rel="next"',
					},
				},
			);
		if (n === 2) return { results: [page(1), page(2)] };
		return detail(n - 2);
	});
	assert.equal(urls[1].searchParams.get("cursor"), "abc");
	assert.equal(urls[1].searchParams.get("depth"), "5");
	assert.deepEqual(
		sources.map((s) => s.externalIdentifier),
		["1", "2"],
	);
	assert.equal(chunks.length, 2);
	assert.deepEqual(deleted, ["old88"]);
});
test("a failed continuation stops before any writes", async (t) => {
	const { run, deleted, sources } = scenario(t);
	await assert.rejects(
		run((_, n) =>
			n === 1
				? { results: [page(1)], _links: { next: "?cursor=b" } }
				: new Response(null, { status: 403 }),
		),
		/403/,
	);
	assert.equal(sources.length, 0);
	assert.equal(deleted.length, 0);
});
test("no deletion after a later page error", async (t) => {
	const { run, deleted } = scenario(t);
	await assert.rejects(
		run((_, n) =>
			n === 1
				? { results: [page(1), page(2)] }
				: n === 2
					? detail(1)
					: new Response(null, { status: 404 }),
		),
		/404/,
	);
	assert.equal(deleted.length, 0);
});
test("no deletion after an interrupted chunk write", async (t) => {
	const { run, deleted } = scenario(t, {
		api: {
			async createKnowledgeChunk() {
				throw new Error("write failed");
			},
		},
	});
	await assert.rejects(
		run((_, n) => (n === 1 ? { results: [page(1)] } : detail(1))),
		/write failed/,
	);
	assert.equal(deleted.length, 0);
});
test("no deletion when an existing page unexpectedly has zero chunks", async (t) => {
	const { run, deleted, sources } = scenario(t);
	await assert.rejects(
		run(
			(_, n) =>
				n === 1 ? { results: [page(1)] } : detail(1, "/spaces/X/pages/1", ""),
			[previous(1), previous(88)],
		),
		/empty/,
	);
	assert.equal(sources.length, 0);
	assert.equal(deleted.length, 0);
});
test("source URL or tags change content hash while tag order does not", async (t) => {
	const { run, sources, chunks } = scenario(t);
	for (const [path, tags] of [
		["a", ["z", "b"]],
		["a", ["b", "z"]],
		["b", ["b", "z"]],
		["b", ["x"]],
	]) {
		await run(
			(_, n) =>
				n % 2 === 1
					? { results: [page(1)] }
					: detail(1, `/wiki/spaces/X/pages/1/${path}`),
			[],
			{ sourceTags: tags },
		);
	}
	const hashes = sources.map((s) => s.contentHashOrTimestamp);
	assert.equal(hashes[0], hashes[1]);
	assert.notEqual(hashes[1], hashes[2]);
	assert.notEqual(hashes[2], hashes[3]);
	assert.equal(chunks[0].data.url, `${site}/wiki/spaces/X/pages/1/a`);
});
test("parent included in listing is processed only once", async (t) => {
	const { run, sources, deleted } = scenario(t);
	await run(
		(_, n) =>
			n === 1 ? page(1) : n === 2 ? { results: [page(1)] } : detail(1),
		[previous(1)],
		{ confluenceUrl: `${site}/wiki/spaces/X/pages/1` },
	);
	assert.equal(sources.length, 1);
	assert.deepEqual(deleted, []);
});
test("temporary read failure retries without repeating writes", async (t) => {
	const { run, sources, chunks, urls } = scenario(t);
	await run((_, n) =>
		n === 1
			? new Response(null, { status: 502, headers: { "retry-after": "0" } })
			: n === 2
				? { results: [page(1)] }
				: detail(1),
	);
	assert.equal(urls.length, 3);
	assert.equal(sources.length, 1);
	assert.equal(chunks.length, 1);
});
test("an HTTP partial response cannot trigger reconciliation", async (t) => {
	const { run, deleted, sources } = scenario(t);
	await assert.rejects(
		run(() => Response.json({ results: [page(1)] }, { status: 206 })),
		/206/,
	);
	assert.equal(sources.length, 0);
	assert.equal(deleted.length, 0);
});

for (const root of ["folder", "pages"]) {
	test(`${root} continues with page 3 after a rejected chunk on page 2`, async (t) => {
		const writes = [];
		const { run, deleted, sources } = scenario(t, {
			api: {
				async createKnowledgeChunk({ knowledgeSourceId }) {
					writes.push(knowledgeSourceId);
					if (knowledgeSourceId === "2") throw new Error("dummy-secret");
				},
			},
		});
		const isPage = root === "pages";
		const response = (url) => {
			if (url.pathname.endsWith("/descendants"))
				return { results: [page(1), page(2), page(3)] };
			const id = url.pathname.split("/").pop();
			if (!url.searchParams.has("body-format")) return page(id);
			return id === "2"
				? detail(2, "/spaces/X/pages/2", "<p>A</p><h2>B</h2><p>C</p>")
				: detail(id);
		};
		let failure;
		try {
			await run(response, [previous(88)], {
				confluenceUrl: `${site}/wiki/spaces/X/${root}/1`,
				descendants: isPage,
			});
		} catch (error) {
			failure = error;
		}
		assert.deepEqual(writes, ["1", "2", "3"]);
		assert.deepEqual(
			sources.map((s) => s.externalIdentifier),
			["1", "2", "2", "3"],
		);
		assert.match(sources[2].description, /Incomplete chunk write/);
		assert.equal(
			sources[1].contentHashOrTimestamp,
			sources[2].contentHashOrTimestamp,
		);
		assert.deepEqual(deleted, []);
		assert.match(
			failure.message,
			/3 pages, 2 written, 0 unchanged, 0 empty, 1 failed/,
		);
		assert.match(failure.message, /Cleanup skipped.*page 2 chunk 1\/2/);
		assert.doesNotMatch(failure.message, /dummy-secret/);
	});
}
test("multiple independent failures, unchanged and empty pages keep the last valid source", async (t) => {
	const { run, deleted, chunks } = scenario(t, {
		api: {
			async upsertKnowledgeSource({ externalIdentifier: id, description }) {
				if (!description.startsWith("[Confluence]")) return null;
				if (id === "3") throw new Error("private page data");
				return id === "4" ? null : { knowledgeSourceId: id };
			},
		},
	});
	await assert.rejects(
		run(
			(url, n) => {
				if (n === 1) return { results: [1, 2, 3, 4, 5, 6, 7].map(page) };
				const id = url.pathname.split("/").pop();
				if (id === "1") return new Response(null, { status: 404 });
				if (id === "2" || id === "5")
					return detail(id, `/spaces/X/pages/${id}`, "");
				if (id === "6") return { id };
				return detail(id);
			},
			[previous(2), previous(4), previous(88)],
		),
		(error) => {
			assert.match(
				error.message,
				/7 pages, 1 written, 1 unchanged, 1 empty, 4 failed/,
			);
			assert.match(
				error.message,
				/page 1 .*HTTP 404.*page 2 .*empty.*page 3 source write failed.*page 6 read\/parse/,
			);
			assert.doesNotMatch(error.message, /private page data/);
			return true;
		},
	);
	assert.deepEqual(
		chunks.map((c) => c.knowledgeSourceId),
		["7"],
	);
	assert.deepEqual(deleted, []);
});
test("bounded summary still processes all pages after many failures", async (t) => {
	const { run, deleted, chunks } = scenario(t);
	await assert.rejects(
		run((_url, n) => {
			if (n === 1)
				return { results: Array.from({ length: 51 }, (_, i) => page(i + 1)) };
			return n === 52 ? detail(51) : new Response(null, { status: 403 });
		}),
		/50 failed.*and 42 more/,
	);
	assert.deepEqual(
		chunks.map((c) => c.knowledgeSourceId),
		["51"],
	);
	assert.deepEqual(deleted, []);
});

const label = (id, name, prefix = "global") => ({
	id: String(id),
	name,
	prefix,
});
const labelled = (id, results, hasMore = false) => ({
	...detail(id),
	labels: { results, meta: { hasMore } },
});
test("global labels merge per page and exclude personal, duplicate and removed labels", async (t) => {
	const { run, sources, urls } = scenario(t);
	await run(
		(_url, n) =>
			n === 1
				? { results: [page(1), page(2)] }
				: n === 2
					? labelled(1, [
							label(1, "HR"),
							label(2, "hr"),
							label(3, "hidden", "my"),
							label(4, "Café.Demo"),
							label(5, "docs-chat"),
						])
					: labelled(2, []),
		[{ ...previous(1), tags: ["stale"] }],
		{ syncLabels: true, sourceTags: ["docs-chat", "fixed"], maxDepth: 2 },
	);
	assert.equal(urls.length, 3);
	assert.equal(urls[0].searchParams.get("depth"), "2");
	assert.equal(urls[1].searchParams.get("include-labels"), "true");
	assert.deepEqual(sources[0].tags, ["docs-chat", "fixed", "cafe-demo", "hr"]);
	assert.deepEqual(sources[1].tags, ["docs-chat", "fixed"]);
});
test("label-only changes update source tags without forcing a chunk rewrite", async (t) => {
	const updates = [];
	const { run, chunks } = scenario(t, {
		api: {
			async upsertKnowledgeSource(source) {
				if (!source.description.startsWith("[Confluence]")) return null;
				updates.push(source);
				return updates.length === 1 ? { knowledgeSourceId: "1" } : null;
			},
		},
	});
	for (const labels of [[label(1, "hr")], [label(2, "new")], []]) {
		await run(
			(url) =>
				url.pathname.endsWith("/descendants")
					? { results: [page(1)] }
					: labelled(1, labels),
			[previous(1)],
			{ syncLabels: true },
		);
	}
	assert.equal(new Set(updates.map((s) => s.contentHashOrTimestamp)).size, 1);
	assert.equal(chunks.length, 1);
	assert.deepEqual(
		updates.map((s) => s.tags),
		[["tag", "hr"], ["tag", "new"], ["tag"]],
	);
});
test("label paging uses the gateway and deduplicates results", async (t) => {
	const { run, sources, urls } = scenario(t);
	await run(
		(_url, n) => {
			if (n === 1) return { results: [page(1)] };
			if (n === 2) return labelled(1, [label(1, "partial")], true);
			if (n === 3)
				return {
					results: [label(1, "a")],
					_links: { next: "https://other.invalid/?cursor=next" },
				};
			return {
				results: [label(1, "a"), label(2, "b"), label(3, "private", "my")],
			};
		},
		[],
		{ syncLabels: true },
	);
	assert.equal(urls.length, 4);
	assert.equal(
		urls[2].href,
		`${gateway}/wiki/api/v2/pages/1/labels?prefix=global&limit=250`,
	);
	assert.equal(urls[3].searchParams.get("cursor"), "next");
	assert.deepEqual(sources[0].tags, ["tag", "a", "b"]);
});
test("failed, incomplete, unusable or excessive labels block only that source and prevent cleanup", async (t) => {
	const { run, sources, deleted } = scenario(t);
	await assert.rejects(
		run(
			(url) => {
				if (url.pathname.endsWith("/descendants"))
					return { results: [1, 2, 3, 4, 5].map(page) };
				const id = url.pathname.match(/pages\/(\d+)/)[1];
				if (url.pathname.endsWith("/labels"))
					return id === "1"
						? new Response(null, { status: 403 })
						: { results: [], meta: { hasMore: true } };
				if (id === "1" || id === "2") return detail(id);
				if (id === "3") return labelled(id, [label(4, "☀")]);
				return labelled(
					id,
					Array.from({ length: id === "4" ? 50 : 49 }, (_, i) =>
						label(i, `hr-${i}`),
					),
				);
			},
			[previous(88)],
			{ syncLabels: true },
		),
		/4 failed.*page 1 label retrieval failed HTTP 403.*page 2 label retrieval.*page 3 label conversion.*page 4 label conversion/,
	);
	assert.equal(sources.length, 1);
	assert.equal(sources[0].externalIdentifier, "5");
	assert.equal(sources[0].tags.length, 50);
	assert.deepEqual(deleted, []);
});
test("existing configs request no labels, invalid depths abort before a listing", async (t) => {
	const { run, urls, sources } = scenario(t);
	for (const maxDepth of [0, 6, 2.1]) {
		await assert.rejects(
			run(() => ({}), [], { maxDepth }),
			/Maximum Depth/,
		);
	}
	assert.equal(urls.length, 0);
	await run((_url, n) =>
		n === 1 ? { results: [page(1)] } : labelled(1, [label(1, "hr")]),
	);
	assert.equal(urls.length, 2);
	assert.equal(urls[1].searchParams.has("include-labels"), false);
	assert.deepEqual(sources[0].tags, ["tag"]);
});

test("an ambiguous chunk rejection reports the failing position, acknowledged writes and capacity guidance", async (t) => {
	let writes = 0;
	const { run, deleted } = scenario(t, {
		api: {
			async createKnowledgeChunk() {
				if (++writes === 2)
					throw new Error(
						"Error while creating chunk in source with id private-id",
					);
			},
		},
	});
	await assert.rejects(
		run((_url, n) =>
			n === 1
				? { results: [page(1), page(2)] }
				: n === 2
					? detail(
							1,
							"/spaces/X/pages/1",
							"<p>First</p><h2>Title</h2><p>Second</p>",
						)
					: detail(2),
		),
		(error) => {
			assert.match(
				error.message,
				/Admin Center.*does not confirm.*3 prepared, 0 unchanged, 2 writes acknowledged, 1 writes rejected/,
			);
			assert.match(error.message, /page 1 chunk 2\/2/);
			assert.doesNotMatch(error.message, /private-id|reported a chunk quota/);
			return true;
		},
	);
	assert.equal(writes, 3);
	assert.deepEqual(deleted, []);
});

test("explicit quota errors survive the example limit without exposing SDK error details", async (t) => {
	const { run, deleted } = scenario(t, {
		api: {
			async upsertKnowledgeSource(source) {
				if (!source.description.startsWith("[Confluence]")) return null;
				if (source.externalIdentifier === "10") return null;
				if (source.externalIdentifier === "9")
					throw {
						code: "KNOWLEDGE_CHUNK_LIMIT_EXCEEDED",
						message: "private data",
					};
				throw new Error("private data");
			},
		},
	});
	await assert.rejects(
		run((_url, n) =>
			n === 1
				? { results: Array.from({ length: 10 }, (_, i) => page(i + 1)) }
				: detail(n - 1),
		),
		(error) => {
			assert.match(
				error.message,
				/reported a chunk quota limit.*Admin Center.*10 prepared, 1 unchanged.*and 1 more/,
			);
			assert.doesNotMatch(error.message, /private data/);
			return true;
		},
	);
	assert.deepEqual(deleted, []);
});

test("a rate limit and per-source errors are not an organization quota", () => {
	const {
		ChunkReport,
	} = require("../build/knowledge-connectors/helper/chunkLimits");
	for (const cause of [
		new Error("Chunk rate limit exceeded"),
		"chunk limit exceeded per source",
		{ status: 429 },
		null,
	]) {
		const report = new ChunkReport();
		report.writeFailed(cause, true);
		assert.doesNotMatch(report.summary(), /reported a chunk quota/);
	}
	for (const cause of [
		new Error("Maximum number of Knowledge Chunks reached"),
		"Chunk quota exhausted",
		new Error("Organization has exceeded the Knowledge Chunk limit"),
	]) {
		const report = new ChunkReport();
		report.writeFailed(cause, true);
		assert.match(report.summary(), /reported a chunk quota/);
	}
});

test("over 1000 chunks is a local size failure and leaves other pages usable", async (t) => {
	const { run, sources, deleted } = scenario(t);
	await assert.rejects(
		run((_url, n) =>
			n === 1
				? { results: [page(1), page(2)] }
				: n === 2
					? detail(
							1,
							"/spaces/X/pages/1",
							"<h2>Item</h2><p>Text</p>".repeat(1001),
						)
					: detail(2),
		),
		(error) => {
			assert.match(
				error.message,
				/page 1 exceeds 1000 chunks per source.*Split the document/,
			);
			assert.doesNotMatch(error.message, /Admin Center/);
			return true;
		},
	);
	assert.deepEqual(
		sources.map((s) => s.externalIdentifier),
		["2"],
	);
	assert.deepEqual(deleted, []);
});
