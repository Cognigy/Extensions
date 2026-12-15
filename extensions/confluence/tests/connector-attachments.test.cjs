const { test } = require("node:test");
const assert = require("node:assert/strict");
const connector = require("../build/module").default.knowledge[0];
const { Client } = require("../build/client");
const { makePdf } = require("./pdf-fixture.cjs");
const { pdfChunks } = require("../build/knowledge-connectors/helper/pdf");
const site = "https://example.atlassian.net",
	base =
		"https://api.atlassian.com/ex/confluence/11111111-2222-4333-8444-555555555555";
const connection = {
	domain: base,
	email: "user@example.test",
	key: "mock-token",
};
const link = `${site}/wiki/spaces/DOC/pages/1`;
const media =
	"https://api.media.atlassian.com/file/42/binary?token=private-signature";
const ref = (id) => ({
	id: String(id),
	title: `Test ${id}`,
	spaceId: "19",
	status: "current",
});
const file = (id, title = "Policy.pdf") => ({
	id: `att${id}`,
	title,
	version: { number: 3 },
	mediaType: "application/pdf",
});
const html =
	'<p><ac:structured-macro ac:name="view-file"><ac:parameter ac:name="name"><ri:attachment ri:filename="Policy.pdf" /></ac:parameter></ac:structured-macro></p>';
const page = (id, value = html) => ({
	...ref(id),
	_links: { webui: `/spaces/DOC/pages/${id}` },
	body: { storage: { value } },
	labels: {
		results: [
			{ name: "Guides", prefix: "global", id: "9" },
			{ name: "private", prefix: "my", id: "2" },
		],
		meta: { hasMore: false },
	},
});
const old = { externalIdentifier: "pdf:1:12", knowledgeSourceId: "previous" };
function harness(t, handler, settings = {}) {
	const calls = [],
		sources = [],
		chunks = [],
		removed = [];
	t.mock.method(globalThis, "fetch", async (u, opts) => {
		const url = new URL(u);
		if (url.pathname === "/_edge/tenant_info")
			return Response.json({
				cloudId: new URL(base).pathname.split("/").pop(),
			});
		calls.push({
			url,
			auth: new Headers(opts.headers).get("authorization"),
			redirect: opts.redirect,
		});
		const value = handler(
			url.pathname.replace(new URL(base).pathname, ""),
			url,
			opts,
		);
		if (value instanceof Response) return value;
		if (value instanceof Uint8Array) return new Response(value);
		if (value == null) throw new Error(`Missing stub ${url.pathname}`);
		return Response.json(value);
	});
	const api = {
		async upsertKnowledgeSource(s) {
			if (!s.description.startsWith("[Confluence]")) return null;
			sources.push(s);
			return settings.unchanged
				? null
				: { knowledgeSourceId: s.externalIdentifier };
		},
		async createKnowledgeChunk(c) {
			if (settings.fail === c.knowledgeSourceId)
				throw new Error("mock-token private");
			chunks.push(c);
		},
		async deleteKnowledgeSource(s) {
			removed.push(s.knowledgeSourceId);
		},
	};
	const run = (options = {}, saved = []) =>
		connector.function({
			api,
			sources: saved,
			config: {
				connection,
				useCloudGateway: true,
				confluenceUrl: site,
				spaceKey: "DOC",
				includePdfs: true,
				sourceTags: ["site"],
				syncLabels: true,
				descendants: false,
				maxDepth: 1,
				...options,
			},
		});
	return { run, calls, sources, chunks, removed };
}
function inventory(path, ids = [1]) {
	if (path === "/wiki/api/v2/spaces")
		return {
			results: [{ id: "19", key: "DOC" }],
			_links: { base: `${site}/wiki` },
		};
	if (path === "/wiki/api/v2/spaces/19/pages") return { results: ids.map(ref) };
}
test("a space-key-only import indexes PDF-only pages, inherited tags, page numbers and safe citations", async (t) => {
	const { run, calls, sources, chunks, removed } = harness(t, (path) => {
		if (path.endsWith("pages/1/attachments"))
			return {
				results: [
					file(10),
					file(11, "Other document.PDF"),
					{ id: "att99", title: "logo.png", mediaType: "image/png" },
				],
			};
		if (path.endsWith("pages/2/attachments")) return { results: [file(15)] };
		if (path.endsWith("/pages/1")) return page(1);
		if (path.endsWith("/pages/2")) return page(2);
		if (path.endsWith("/att10/download")) return Response.redirect(media, 302);
		if (path.endsWith("/att11/download")) return makePdf("Second attachment");
		if (path.endsWith("/att15/download")) return makePdf("Another article");
		if (path === "/file/42/binary")
			return makePdf("Café first page", "Next page");
		return inventory(path, [1, 2]);
	});
	await run({ confluenceUrl: "" }, [old]);
	assert.deepEqual(
		sources.map((s) => s.externalIdentifier),
		["pdf:1:10", "pdf:1:11", "pdf:2:15"],
	);
	assert.equal(new Set(sources.map((s) => s.name)).size, 3);
	assert.equal(calls[0].url.searchParams.get("keys"), "DOC");
	assert.equal(calls[1].url.searchParams.get("depth"), "all");
	assert.equal(calls[1].url.searchParams.get("status"), "current");
	assert.ok(
		calls.every((c) =>
			c.url.href === media
				? !c.auth
				: c.url.href.startsWith(`${base}/wiki/`) &&
					c.auth?.startsWith("Basic "),
		),
	);
	assert.equal(calls.filter((c) => c.url.href === media).length, 1);
	assert.ok(
		calls
			.filter((c) => c.url.pathname.endsWith("/download"))
			.every(
				(c) =>
					c.redirect === "manual" && c.url.searchParams.get("version") === "3",
			),
	);
	assert.equal(chunks.length, 4);
	assert.deepEqual(
		chunks.map((c) => c.data.pdfPage),
		[1, 2, 1, 1],
	);
	assert.equal(chunks[0].data.pageUrl, link);
	assert.equal(
		new URL(chunks[0].data.url).searchParams.get("preview"),
		"/1/10/Policy.pdf",
	);
	assert.match(chunks[0].text, /Café first page/);
	assert.match(chunks[1].text, /Next page/);
	assert.ok(sources.every((s) => s.tags.join(",") === "site,guides"));
	assert.doesNotMatch(
		JSON.stringify({ sources, chunks }),
		/private-signature|mock-token|user@example|api\.media|api\.atlassian/,
	);
	assert.deepEqual(removed, ["previous"]);
});
test("106 current pages from different branches, one cursor, no fixed IDs or descendant depth limit", async (t) => {
	const { run, calls, sources, chunks } = harness(t, (path, url) => {
		if (path.endsWith("/spaces/19/pages")) {
			const next = url.searchParams.has("cursor");
			return {
				results: Array.from({ length: 53 }, (_, i) =>
					ref(i + 1 + (next ? 53 : 0)),
				),
				_links: next ? {} : { next: "?cursor=more" },
			};
		}
		if (path.match(/\/pages\/\d+$/))
			return page(path.split("/").pop(), "<p>Example</p>");
		return inventory(path);
	});
	await run({ includePdfs: false, confluenceUrl: `${site}/wiki` });
	assert.equal(sources.length, 106);
	assert.equal(chunks.length, 106);
	assert.equal(calls.length, 109);
	assert.ok(!calls.some((c) => c.url.href.includes("descendants")));
});
test("the legacy URL selects only its branch, defaults to no PDF requests and preserves stable article IDs", async (t) => {
	const { run, calls, sources } = harness(t, (path, url) => {
		if (path.endsWith("/pages/1/descendants"))
			return { results: [{ ...ref(2), type: "page" }] };
		if (path.endsWith("/pages/1") && !url.searchParams.has("body-format"))
			return ref(1);
		return page(path.split("/").pop(), "<p>Business as usual</p>");
	});
	await run({
		spaceKey: undefined,
		includePdfs: undefined,
		confluenceUrl: link,
		descendants: true,
	});
	assert.deepEqual(
		sources.map((s) => s.externalIdentifier),
		["1", "2"],
	);
	assert.equal(calls.length, 4);
	assert.ok(calls.every((c) => c.url.pathname.includes("/wiki/api/v2/pages/")));
});
test("an ambiguous or empty scope cannot silently broaden an import or delete sources", async (t) => {
	const { run, calls, removed } = harness(t, () => null);
	await assert.rejects(run({ confluenceUrl: link }, [old]), /site URL only/);
	await assert.rejects(
		run({ confluenceUrl: "", spaceKey: "" }, [old]),
		/Space Key/,
	);
	await assert.rejects(
		run({ confluenceUrl: `${site}/wiki/spaces/DOC/folder/7` }, [old]),
		/site URL only/,
	);
	await assert.rejects(
		run({ confluenceUrl: "", useCloudGateway: false }, [old]),
		/Gateway/,
	);
	assert.deepEqual(removed, []);
	assert.deepEqual(calls, []);
});
test("corrupt, textless, denied and oversize PDFs preserve valid text, sibling files, later articles and old sources", async (t) => {
	const { run, sources, chunks, removed } = harness(t, (path) => {
		if (path.endsWith("/pages/1")) return page(1, "<p>First article</p>");
		if (path.endsWith("/pages/2")) return page(2, "<p>Next article</p>");
		if (path.endsWith("/pages/1/attachments"))
			return {
				results: [
					file(20),
					file(21),
					file(22),
					{ ...file(23), fileSize: 11000000 },
					file(24),
				],
			};
		if (path.endsWith("/pages/2/attachments")) return { results: [] };
		if (path.endsWith("/att20/download"))
			return new Response("%PDF-1.6\nbroken");
		if (path.endsWith("/att21/download")) return makePdf("");
		if (path.endsWith("/att22/download"))
			return new Response("mock-token", { status: 403 });
		if (path.endsWith("/att24/download")) return makePdf("Still imported");
		return inventory(path, [1, 2]);
	});
	await assert.rejects(run({}, [old]), (err) => {
		assert.match(
			err.message,
			/2 pages, 2 written.*1 written, 0 unchanged, 3 errors.*Cleanup skipped/,
		);
		assert.match(
			err.message,
			/att20.*pdf_invalid.*att22.*403.*att23.*size.*Skipped 1 PDF.*pdf_no_text.*pdf:1:21/,
		);
		assert.doesNotMatch(err.message, /mock-token|Policy.pdf|private-signature/);
		return true;
	});
	assert.deepEqual(
		sources.map((s) => s.externalIdentifier),
		["1", "pdf:1:24", "2"],
	);
	assert.equal(chunks.length, 3);
	assert.deepEqual(removed, []);
});
test("failed PDF chunk writes prevent cleanup and do not stop the next file", async (t) => {
	const { run, chunks, removed } = harness(
		t,
		(path) => {
			if (path.endsWith("/pages/1")) return page(1);
			if (path.endsWith("/attachments"))
				return { results: [file(20), file(21)] };
			if (path.endsWith("/download")) return makePdf("Hello");
			return inventory(path);
		},
		{ fail: "pdf:1:20" },
	);
	await assert.rejects(
		run({}, [old]),
		/Cleanup skipped.*page 1 PDF att20 chunk 1\/1/,
	);
	assert.equal(chunks[0].knowledgeSourceId, "pdf:1:21");
	assert.deepEqual(removed, []);
});
test("large text PDFs split into nonempty chunks under the text and metadata limits", async () => {
	const text = Array.from(
		{ length: 48 },
		(_, i) => `Number ${i} ${"abc def ghi ".repeat(5)}`,
	).join("\n");
	const chunks = await pdfChunks(
		makePdf(text, "", "Page three"),
		ref(1),
		file(42),
		link,
	);
	assert.ok(chunks.length >= 3);
	assert.ok(
		chunks.every(
			(c) =>
				c.text.length <= 2000 &&
				c.text.trim() &&
				Object.values(c.data).every((v) => String(v).length <= 1000),
		),
	);
	assert.equal(chunks.at(-1).data.pdfPage, 3);
	assert.match(chunks.map((c) => c.text).join(" "), /Number 47/);
	assert.ok(!chunks.some((c) => c.data.pdfPage === 2));
});
test("redirects cannot leave trusted origins, expose credentials, or pass partial and oversized files", async (t) => {
	const client = new Client(connection);
	const route = "/wiki/rest/api/content/1/child/attachment/att2/download";
	const responses = [
		...[
			"https://example.org/a",
			"https://api.media.atlassian.com.example.org",
			"http://api.media.atlassian.com/",
			"https://user@api.media.atlassian.com/a",
			"https://api.media.atlassian.com:9876/a",
		].map((url) => Response.redirect(url, 302)),
		new Response("x", { status: 206 }),
		new Response("payload"),
		new Response("x", { headers: { "Content-Length": "18" } }),
		new Response("x", { headers: { "Content-Length": "2" } }),
	];
	const num = responses.length;
	const mock = t.mock.method(globalThis, "fetch", async () =>
		responses.shift(),
	);
	for (let i = 0; i < 5; i++)
		await assert.rejects(
			client.download(route, 5),
			/Unsupported attachment redirect/,
		);
	await assert.rejects(client.download(route, 5), /206/);
	await assert.rejects(client.download(route, 5), /size limit/);
	await assert.rejects(client.download(route, 5), /size limit/);
	await assert.rejects(client.download(route, 5), /Incomplete/);
	await assert.rejects(
		client.download("/wiki/../other", 42),
		/Invalid attachment/,
	);
	assert.equal(mock.mock.callCount(), num);
});
test("reject lookalike gateways and mismatched direct site before sending credentials", async (t) => {
	const { run, calls } = harness(t, () => null);
	await assert.rejects(
		run({
			connection: {
				...connection,
				domain: "https://api.atlassian.com.example.test",
			},
		}),
		/gateway host/,
	);
	await assert.rejects(
		run({
			connection: { ...connection, domain: "https://unrelated.atlassian.net" },
			useCloudGateway: false,
		}),
		/configured site/,
	);
	await assert.rejects(
		run({
			connection: { ...connection, domain: base },
			useCloudGateway: false,
		}),
		/configured site/,
	);
	assert.equal(calls.length, 0);
});
test("a moved or archived page can't import its text or attachments, but the next current page can", async (t) => {
	const { run, calls, sources, removed } = harness(t, (path) => {
		if (path.endsWith("/pages/1")) return { ...page(1), spaceId: "209" };
		if (path.endsWith("/pages/2")) return { ...page(2), status: "archived" };
		if (path.endsWith("/pages/3")) return page(3, "<p>Last</p>");
		if (path.endsWith("/attachments")) return { results: [] };
		return inventory(path, [1, 2, 3]);
	});
	await assert.rejects(run({}, [old]), /2 failed.*Cleanup skipped/);
	assert.deepEqual(
		sources.map((s) => s.externalIdentifier),
		["3"],
	);
	assert.equal(
		calls.filter((c) => c.url.pathname.endsWith("/attachments")).length,
		1,
	);
	assert.deepEqual(removed, []);
});
test("query strings in returned page links cannot enter page or PDF metadata", async (t) => {
	const { run, chunks } = harness(t, (path) => {
		if (path.endsWith("/pages/1"))
			return {
				...page(1, "<p>Body</p>"),
				_links: { webui: "/spaces/DOC/pages/1?secret=hidden#frag" },
			};
		if (path.endsWith("/attachments")) return { results: [file(10)] };
		if (path.endsWith("/download")) return makePdf("Real text");
		return inventory(path);
	});
	await run();
	assert.equal(chunks.length, 2);
	assert.doesNotMatch(JSON.stringify(chunks), /secret|hidden|frag/);
});
test("failed cleanup masks upstream details", async (t) => {
	harness(t, (path) =>
		path.endsWith("/pages/1") ? page(1, "<p>Test</p>") : inventory(path),
	);
	await assert.rejects(
		connector.function({
			config: {
				connection,
				useCloudGateway: true,
				spaceKey: "DOC",
				sourceTags: [],
			},
			sources: [old],
			api: {
				upsertKnowledgeSource: async () => null,
				deleteKnowledgeSource: async () => {
					throw new Error("mock-token");
				},
			},
		}),
		(err) => {
			assert.match(err.message, /cleanup interrupted after 0/);
			assert.doesNotMatch(err.message, /mock-token/);
			return true;
		},
	);
});
test("a label-only update on a PDF upserts tags and creates no duplicate chunks", async (t) => {
	const { run, sources, chunks, removed } = harness(
		t,
		(path) => {
			if (path.endsWith("/pages/1")) return page(1);
			if (path.endsWith("/attachments")) return { results: [file(12)] };
			if (path.endsWith("/download")) return makePdf("Unchanged");
			return inventory(path);
		},
		{ unchanged: true },
	);
	await run({}, [old]);
	assert.deepEqual(sources[0].tags, ["site", "guides"]);
	assert.equal(sources[0].externalIdentifier, old.externalIdentifier);
	assert.deepEqual(chunks, []);
	assert.deepEqual(removed, []);
});
test("page and folder imports also discover PDF-only pages", async (t) => {
	const { run, sources } = harness(t, (path, url) => {
		if (path.endsWith("/folders/22/descendants"))
			return { results: [{ ...ref(1), type: "page" }] };
		if (path.endsWith("/pages/1"))
			return url.searchParams.has("body-format") ? page(1) : ref(1);
		if (path.endsWith("/attachments")) return { results: [file(12)] };
		if (path.endsWith("/download")) return makePdf("PDF on a page");
	});
	for (const confluenceUrl of [link, `${site}/wiki/spaces/DOC/folder/22`])
		await run({ spaceKey: "", confluenceUrl });
	assert.deepEqual(
		sources.map((s) => s.externalIdentifier),
		["pdf:1:12", "pdf:1:12"],
	);
	assert.equal(
		sources[0].contentHashOrTimestamp,
		sources[1].contentHashOrTimestamp,
	);
});

test("a textless PDF emits one safe warning, removes its last readable source and allows other work", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const { run, removed, chunks, sources } = harness(t, (path) => {
		if (path.endsWith("/pages/1")) return page(1, "<p>Body</p>");
		if (path.endsWith("/attachments"))
			return { results: [file(12, "Sensitive.pdf"), file(13)] };
		if (path.endsWith("/att12/download")) return makePdf("", "");
		if (path.endsWith("/att13/download")) return makePdf("", "Readable");
		return inventory(path);
	});
	await run({}, [
		old,
		{ externalIdentifier: "99", knowledgeSourceId: "obsolete" },
	]);
	assert.deepEqual(removed, ["previous", "obsolete"]);
	assert.deepEqual(
		sources.map((s) => s.externalIdentifier),
		["1", "pdf:1:13"],
	);
	assert.equal(chunks.length, 2);
	assert.equal(chunks[1].data.pdfPage, 2);
	assert.equal(warnings.mock.callCount(), 1);
	const [warning] = warnings.mock.calls[0].arguments;
	assert.match(warning, /Skipped 1 PDF.*pdf_no_text.*pdf:1:12/);
	assert.doesNotMatch(warning, /Sensitive|token|https:|signature/);
});

test("an entirely textless import is nonfatal and removes only the matching old PDF", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const { run, removed, chunks, sources } = harness(t, (path) => {
		if (path.endsWith("/pages/1")) return page(1);
		if (path.endsWith("/attachments"))
			return { results: Array.from({ length: 7 }, (_, i) => file(i + 12)) };
		if (path.endsWith("/download")) return makePdf(" ");
		return inventory(path);
	});
	await run({}, [
		old,
		{ externalIdentifier: "3", knowledgeSourceId: "old-page" },
	]);
	await run({}, []);
	assert.equal(warnings.mock.callCount(), 2);
	assert.match(warnings.mock.calls[0].arguments[0], /Skipped 7 PDF/);
	assert.equal(warnings.mock.calls[0].arguments[0].match(/pdf:1:/g).length, 5);
	assert.deepEqual([removed, chunks, sources], [["previous"], [], []]);
});
