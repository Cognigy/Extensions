const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const {
	buildArticleSourcePrefix, resolveArticleScope, zohoDeskKnowledgeConnector: connector
} = require("../build/knowledge-connectors/zohoDeskKnowledgeConnector.js");

const tenant = { dataCenter: "eu", orgId: "123456789" };
const prefix = (permission = "ALL", owner = tenant, name = "Zoho Desk",
	scope = `root-all:category-all:children-false:permission-${permission}`) =>
	buildArticleSourcePrefix(owner, name, scope, permission);
const source = (id, externalIdentifier = prefix() + id) => ({
	name: "Zoho Desk: All articles: Same title", knowledgeSourceId: id, externalIdentifier, chunkCount: 1
});
const row = { id: "123", status: "Published", permission: "ALL", latestPublishedVersion: "1.0" };
const article = { ...row, title: "Same title", answer: "<p>Use the account menu.</p>" };
const tree = { id: "10", name: "Help", children: [
	{ id: "11", name: "A", children: [] }, { id: "12", name: "B", children: [] }
] };
let connectionSequence = 0;

// Keep the real OAuth, organization discovery, headers and pagination. Only replace Axios transport.
async function sync({
	config = {}, connection = {}, sources = [], categories = tree, roots = () => [tree],
	list = () => ({ data: [row] }), detail = () => article, status = 200,
	previousHash, fail, failChunkAt, storedSources = new Map()
} = {}) {
	const requests = [], upserts = [], chunks = [], deleted = [];
	const api = {
		async upsertKnowledgeSource(params) {
			upserts.push(params);
			if (fail === "upsert") throw new Error("Write failed");
			if (fail === "missingId") return {};
			const stored = storedSources.get(params.externalIdentifier);
			if (params.contentHashOrTimestamp === (stored?.contentHashOrTimestamp ?? previousHash)) return null;
			const knowledgeSourceId = "source-" + upserts.length;
			// Persist the fingerprint before chunk ingestion, just as a new source can.
			storedSources.set(params.externalIdentifier, { ...params, knowledgeSourceId });
			return { knowledgeSourceId };
		},
		async createKnowledgeChunk(params) {
			chunks.push(params);
			if (chunks.length === failChunkAt) throw new Error("Chunk failed");
		},
		async deleteKnowledgeSource(params) {
			deleted.push(params.knowledgeSourceId);
			if (fail === "delete") throw new Error("Delete failed");
			for (const [key, stored] of storedSources) {
				if (stored.knowledgeSourceId === params.knowledgeSourceId) storedSources.delete(key);
			}
		}
	};
	const previous = axios.defaults.adapter;
	axios.defaults.adapter = async request => {
		const path = new URL(request.url).pathname.replace(/^\/api\/v1/, "");
		requests.push({ path, params: request.params, orgId: request.headers.get("orgId") });
		const ok = (data, code = 200) => ({ status: code, headers: {}, data, config: request });
		if (path === "/oauth/v2/token") return ok({ access_token: "mock", expires_in: 3600 });
		if (path === "/organizations") return ok({ data: [{ id: tenant.orgId }] });
		if (path === "/kbRootCategories") return ok({ data: roots() });
		if (path === "/kbRootCategories/10/categoryTree") return ok(typeof categories === "function" ? categories() : categories);
		if (path === "/articles") return ok(list(request.params), status);
		if (path.startsWith("/articles/")) return ok(detail(path.slice("/articles/".length), request.params));
		throw new Error("Unexpected request " + path);
	};
	let error;
	try {
		await connector.function({ config: { ...config, connection: {
			clientId: "offline-" + ++connectionSequence, clientSecret: "example", refreshToken: "example", ...tenant, ...connection
		} }, sources, api });
	} catch (e) {
		error = e;
	} finally {
		axios.defaults.adapter = previous;
	}
	return { error, requests, upserts, chunks, deleted };
}

test("long source names preserve the unique suffix, article text and stable identity", async () => {
	const title = "A".repeat(215);
	const result = await sync({
		list: () => ({ data: [row, { ...row, id: "456" }] }),
		detail: id => ({ ...article, id, title })
	});
	assert.ifError(result.error);
	assert.equal(result.upserts.length, 2);
	const [first, second] = result.upserts;
	assert.equal(first.externalIdentifier, prefix() + row.id);
	assert.notEqual(first.name, second.name);
	for (const { name, description } of result.upserts) {
		assert.ok(name.length <= 180);
		assert.match(name, / \[[a-f0-9]{12}\]$/);
		assert.ok(description.length <= 200);
	}
	assert.ok(result.chunks[0].text.includes(title));
	const original = await sync();
	assert.equal(first.name.slice(-15), original.upserts[0].name.slice(-15));
	assert.equal(original.upserts[0].name.slice(0, -15), "Zoho Desk: All articles: Same title");
});

test("display names reserve suffix space without cutting a Unicode sequence or shortening the scope key", async () => {
	const name = "P".repeat(164) + "\u{1f469}\u200d\u{1f4bb} Team";
	const run = () => sync({ config: { knowledgeSourcePrefix: name } });
	const result = await run();
	assert.ifError(result.error);
	const stored = result.upserts[0];
	assert.equal(stored.externalIdentifier, prefix("ALL", tenant, name) + row.id);
	assert.equal(stored.name.slice(0, -15), "P".repeat(164));
	assert.deepEqual((await run()).upserts, result.upserts);
});

test("normalize and deduplicate source tags before counting both defaults against the limit", async () => {
	const other = Array.from({ length: 47 }, (_, i) => "department_" + i);
	const tags = [" Zoho Desk ", "ARTICLES", "Service  Desk", "service-desk", "", ...other];
	const result = await sync({ config: { tags } });
	assert.ifError(result.error);
	assert.deepEqual(result.upserts[0].tags, ["zoho-desk", "articles", "service-desk", ...other]);
	const normalized = await sync({ config: { tags: ["service-desk", ...other] } });
	assert.equal(normalized.upserts[0].contentHashOrTimestamp, result.upserts[0].contentHashOrTimestamp);
});

test("invalid or excessive source tags stop before authorization or any source operation", async () => {
	for (const tags of [["private@example.invalid"], [42], "wrong type", Array.from({ length: 49 }, (_, i) => "tag" + i)]) {
		const result = await sync({ config: { tags }, sources: [source("old")] });
		assert.match(result.error?.message ?? "", /tag/i);
		assert.doesNotMatch(result.error.message, /private@example/);
		assert.equal(result.requests.length + result.upserts.length + result.chunks.length + result.deleted.length, 0);
	}
});

test("article chunk limits apply to new inputs and previously saved 3000-character settings", async () => {
	const size = connector.fields.find(field => field.key === "maxChunkCharacters");
	assert.equal(size.params.max, 2000);
	assert.equal(size.defaultValue, 2000);
	for (const maxChunkCharacters of [2000, "2001", 3000]) {
		const result = await sync({ config: { maxChunkCharacters },
			detail: () => ({ ...article, answer: "x".repeat(2400) }) });
		assert.ifError(result.error);
		assert.ok(result.chunks.every(c => c.text.length <= 2000));
		assert.equal(result.chunks.map(c => c.text).join("").split("x").length - 1, 2400);
	}
	for (const maxChunkCharacters of [499, 3001]) {
		const result = await sync({ config: { maxChunkCharacters } });
		assert.match(result.error.message, /Maximum Chunk Characters/);
		assert.equal(result.requests.length, 0);
	}
});

test("source chunk counts are bounded before any source writes or cleanup", async () => {
	for (const count of [999, 1000, 1001]) {
		// The separate title paragraph consumes one chunk.
		const result = await sync({ config: { maxChunkCharacters: 500 }, sources: [source("old")],
			detail: () => ({ ...article, answer: "a".repeat(500 * (count - 1)) }) });
		if (count <= 1000) {
			assert.ifError(result.error);
			assert.equal(result.upserts[0].chunkCount, count);
			assert.equal(result.chunks.length, count);
		} else {
			assert.match(result.error?.message ?? "", /1000 chunks/);
			assert.equal(result.upserts.length + result.chunks.length + result.deleted.length, 0);
		}
	}
});

test("metadata includes the chunk index in the limit and rejects excessive values before upsert", async () => {
	for (const length of [1000, 1001]) {
		const result = await sync({ sources: [source("old")],
			detail: () => ({ ...article, webUrl: "w".repeat(length) }) });
		if (length === 1000) {
			assert.ifError(result.error);
			assert.equal(result.chunks[0].data.webUrl.length, length);
			assert.ok(Object.keys(result.chunks[0].data).length <= 20);
			assert.equal(result.chunks[0].data.chunkIndex, 0);
		} else {
			assert.match(result.error?.message ?? "", /metadata/);
			assert.equal(result.upserts.length + result.chunks.length + result.deleted.length, 0);
		}
	}
});

test("HTML entities are decoded exactly once for article titles, answers and summaries", async () => {
	const result = await sync({ detail: () => ({ ...article,
		title: "A &amp; B", summary: "<p>Use &amp;lt;</p>", answer: "<p>&lt; or &amp;#60; &amp;amp;</p>" }) });
	assert.ifError(result.error);
	assert.equal(result.chunks[0].text, "A & B\n\nUse &lt;\n\n< or &#60; &amp;");
});

test("the unfiltered scope marker cannot be supplied as a category ID", async () => {
	for (const config of [{ categoryId: "all", includeChildCategories: false }, { rootCategoryId: "all" }]) {
		const result = await sync({ config, sources: [source("old")], list: () => ({ data: [] }) });
		assert.deepEqual(result.deleted, []);
		assert.match(result.error?.message ?? "", /category identifier/);
		assert.ok(!result.requests.some(r => r.path === "/articles"));
	}
	const reserved = await sync({ config: { rootCategoryId: "10" },
		categories: { ...tree, children: [{ id: "all", name: "Bad ID", children: [] }] },
		list: () => ({ data: [] }) });
	assert.ok(reserved.error);
	assert.ok(!reserved.requests.some(r => r.path === "/articles"));
});

test("The default import is public, with explicit choices for restricted audiences", async () => {
	const field = connector.fields.find(item => item.key === "permission");
	assert.equal(field.defaultValue, "ALL");
	assert.deepEqual(field.params.options.map(option => option.value), ["ALL", "REGISTEREDUSERS", "AGENTS"]);
	for (const value of [undefined, "", "ALL", "registeredusers", "AGENTS"]) {
		const permission = value ? value.toUpperCase() : "ALL";
		const result = await sync({
			config: { permission: value },
			list: () => ({ data: [{ ...row, permission }] }),
			detail: () => ({ ...article, permission })
		});
		assert.ifError(result.error);
		assert.deepEqual(result.requests.find(r => r.path === "/articles").params,
			{ from: 0, limit: 50, status: "Published", permission });
		assert.equal(result.chunks[0].data.permission, permission);
		assert.equal(result.upserts[0].externalIdentifier, prefix(permission) + row.id);
	}
	const invalid = await sync({ config: { permission: ["AGENTS"] } });
	assert.match(invalid.error.message, /Permission/);
	assert.equal(invalid.requests.length, 0);
});

test("50 and 500 articles use 50-row pages, one resolved organization, and no cleanup on a full final page", async () => {
	for (const maxArticles of [50, 500]) {
		const result = await sync({
			connection: { orgId: undefined }, config: { maxArticles }, sources: [source("old")],
			list: ({ from, limit }) => ({ data: Array.from({ length: limit }, (_, i) => ({ ...row, id: String(from + i + 1) })) }),
			detail: id => ({ ...article, id, answer: "<p>Follow the setup instructions in your account.</p>".repeat(60) })
		});
		assert.ifError(result.error);
		assert.equal(result.requests.filter(r => r.path === "/organizations").length, 1);
		assert.equal(result.requests.filter(r => r.path === "/oauth/v2/token").length, 1);
		assert.deepEqual(result.requests.filter(r => r.path === "/articles").map(r => r.params.from),
			Array.from({ length: maxArticles / 50 }, (_, index) => 50 * index));
		assert.ok(result.requests.filter(r => r.path.startsWith("/articles")).every(r => r.orgId === tenant.orgId));
		assert.equal(result.upserts.length, maxArticles);
		assert.equal(new Set(result.upserts.map(p => p.name)).size, maxArticles);
		assert.equal(new Set(result.upserts.map(p => p.externalIdentifier)).size, maxArticles);
		assert.equal(result.chunks.length, 3 * maxArticles);
		assert.ok(result.chunks.every(c => c.text.length <= 2000));
		assert.deepEqual(result.deleted, []);
	}
});

test("No detail can inherit publication or permission from list results", async () => {
	for (const override of [
		{ id: undefined }, { id: "other" }, { permission: undefined }, { permission: "AGENTS" },
		{ status: undefined }, { status: "Draft" }, { latestPublishedVersion: "1.1" },
		{ title: "" }, { answer: undefined }, { answer: "<p> </p>" }
	]) {
		const result = await sync({ sources: [source("old")], detail: () => ({ ...article, ...override }) });
		assert.ok(result.error);
		assert.deepEqual(result.upserts, []);
		assert.deepEqual(result.deleted, []);
	}
});

test("Malformed or incomplete pages and duplicate rows cannot clear a scope", async () => {
	for (const data of ["<html>Login</html>", null, {}, { data: [], error: "timeout" }, { data: [], hasMore: true },
		{ data: [{}] }, { data: [row, row] }, { data: [{ ...row, permission: "REGISTEREDUSERS" }] },
		{ data: [{ ...row, status: "Draft" }] }]) {
		const result = await sync({ sources: [source("old")], list: () => data });
		assert.ok(result.error);
		assert.deepEqual(result.upserts, []);
		assert.deepEqual(result.deleted, []);
	}
	for (const status of [204, 206]) {
		const result = await sync({ status, sources: [source("old")], list: () => ({ data: [] }) });
		assert.ok(result.error);
		assert.deepEqual(result.deleted, []);
	}
	const repeat = await sync({ config: { maxArticles: 500 }, sources: [source("old")],
		list: () => ({ data: Array.from({ length: 50 }, (_, i) => ({ ...row, id: String(i) })) }) });
	assert.match(repeat.error.message, /Repeated/);
	assert.equal(repeat.requests.filter(r => r.path === "/articles").length, 2);
	assert.deepEqual(repeat.deleted, []);
});

test("Overlapping parent and child lists are deduplicated and conflicting versions fail before writes", async () => {
	const config = { rootCategoryId: "10" };
	const list = ({ categoryId }) => ({ data: categoryId === "12" ? [] : [{ ...row, categoryId: "11" }] });
	const result = await sync({ config, list, detail: () => ({ ...article, category: { id: "11" } }) });
	assert.ifError(result.error);
	assert.equal(result.upserts.length, 1);
	assert.equal(result.requests.filter(r => r.path === "/articles/123").length, 1);
	for (const override of [{ latestPublishedVersion: "2.0" }, { permission: "AGENTS" }, { categoryId: "12" }]) {
		const bad = await sync({ config, sources: [source("old")], list: params =>
			params.categoryId === "11" ? { data: [{ ...row, ...override }] } : list(params) });
		assert.ok(bad.error);
		assert.deepEqual(bad.upserts, []);
		assert.deepEqual(bad.deleted, []);
	}
});

test("A mismatched category or root cannot contribute articles or authorize cleanup", async () => {
	const config = { rootCategoryId: "10", categoryId: "11" };
	const scopedSource = source("old", prefix("ALL", tenant, "Zoho Desk", "root-10:category-11:children-true:permission-ALL") + "old");
	for (const extra of [{}, { categoryId: "12" }, { categoryId: "11", rootCategoryId: "20" },
		{ categoryId: "11", category: { id: "12" } }]) {
		const result = await sync({ config, sources: [scopedSource], detail: () => ({ ...article, ...extra }) });
		assert.match(result.error.message, /category/);
		assert.deepEqual(result.upserts, []);
		assert.deepEqual(result.deleted, []);
	}
	const mismatch = await sync({ config, sources: [scopedSource], categories: { ...tree, id: "20" } });
	assert.match(mismatch.error.message, /selected root/);
	assert.deepEqual(mismatch.deleted, []);
	const incomplete = await sync({ config, sources: [scopedSource], list: () => ({ data: [] }),
		categories: { ...tree, children: [{ id: "11", name: "Incomplete" }] } });
	assert.ifError(incomplete.error);
	assert.deepEqual(incomplete.deleted, []);
});

test("Only exact versioned scope IDs can be deleted, even for identical source names", async () => {
	const sources = [
		source("old"), source("current", prefix() + row.id), source("manual", ""),
		source("legacy", "zohoDesk:published:root-all:category-all:children-false:permission-any:article:old"),
		source("malformed", prefix() + "old:extra"), source("empty", prefix()),
		source("otherPrefix", prefix("ALL", tenant, "Different") + "old"),
		source("otherCategory", prefix("ALL", tenant, "Zoho Desk", "another-scope") + "old")
	];
	const result = await sync({ sources });
	assert.ifError(result.error);
	assert.deepEqual(result.deleted, ["old"]);
	const empty = await sync({ sources, list: () => ({ data: [] }) });
	assert.ifError(empty.error);
	assert.deepEqual(empty.deleted, ["old", "current"]);
});

test("Changed organizations, regions and restricted audiences need separate stores", async () => {
	for (const idPrefix of [prefix("AGENTS"), prefix("REGISTEREDUSERS"), prefix("ALL", { ...tenant, orgId: "42" }),
		prefix("ALL", { ...tenant, dataCenter: "com" })]) {
		const result = await sync({ sources: [source("old", idPrefix + "old")] });
		assert.match(result.error.message, /separate Knowledge Store/);
		assert.deepEqual(result.upserts, []);
		assert.deepEqual(result.deleted, []);
		assert.ok(!result.requests.some(r => r.path === "/articles"));
	}
});

test("The import fingerprint covers actual content, same-count chunk boundaries, tags and metadata", async () => {
	const detail = () => ({ ...article, answer: "a".repeat(900) });
	const config = { maxChunkCharacters: 500 };
	const first = await sync({ config, detail });
	assert.ifError(first.error);
	const previousHash = first.upserts[0].contentHashOrTimestamp;
	const unchanged = await sync({ config, detail, previousHash });
	assert.ifError(unchanged.error);
	assert.deepEqual(unchanged.chunks, []);
	for (const settings of [
		{ config: { maxChunkCharacters: 600 } }, { config: { ...config, tags: ["updated"] } },
		{ detail: () => ({ ...detail(), portalUrl: "https://example.test/guide" }) },
		{ detail: () => ({ ...detail(), answer: "b".repeat(900) }) }
	]) {
		const result = await sync({ config, detail, previousHash, ...settings });
		assert.ifError(result.error);
		assert.equal(result.upserts[0].externalIdentifier, first.upserts[0].externalIdentifier);
		assert.equal(result.chunks.length, first.chunks.length);
		assert.notEqual(result.upserts[0].contentHashOrTimestamp, previousHash);
	}
});

test("Incomplete or failed imports preserve prior sources, and failed cleanup stops immediately", async () => {
	const sources = [source("old"), source("other")];
	const list = () => ({ data: [row, { ...row, id: "456" }] });
	const truncated = await sync({ list, sources, config: { maxArticles: 1 } });
	assert.ifError(truncated.error);
	assert.equal(truncated.upserts.length, 1);
	assert.deepEqual(truncated.deleted, []);
	const partial = await sync({ sources, list, detail: id => id === row.id ? article : null });
	assert.ok(partial.error);
	assert.equal(partial.upserts.length, 1);
	assert.deepEqual(partial.deleted, []);
	for (const fail of ["upsert", "missingId"]) {
		const failed = await sync({ fail, sources });
		assert.ok(failed.error);
		assert.doesNotMatch(failed.error.message, /Write failed/);
		assert.deepEqual(failed.deleted, []);
	}
	const cleanup = await sync({ fail: "delete", sources });
	assert.ok(cleanup.error);
	assert.doesNotMatch(cleanup.error.message, /Delete failed/);
	assert.deepEqual(cleanup.deleted, ["old"]);
});

test("A failed chunk discards only the incomplete source so an unchanged retry rebuilds it", async () => {
	const storedSources = new Map();
	const options = { storedSources, config: { maxChunkCharacters: 500 },
		detail: () => ({ ...article, answer: "a".repeat(900) }) };
	const failed = await sync({ ...options, sources: [source("unrelated")], failChunkAt: 2 });
	assert.match(failed.error?.message ?? "", /article 123 chunk 2\/3/);
	assert.doesNotMatch(failed.error.message, /Chunk failed/);
	assert.deepEqual(failed.deleted, ["source-1"]);
	assert.equal(storedSources.size, 0);

	const retry = await sync(options);
	assert.ifError(retry.error);
	assert.deepEqual(retry.upserts, failed.upserts);
	assert.deepEqual(retry.chunks.map(chunk => chunk.data.chunkIndex), [0, 1, 2]);
	const unchanged = await sync(options);
	assert.ifError(unchanged.error);
	assert.deepEqual(unchanged.chunks, []);
});

test("A failed rollback reports the incomplete source and stops before stale cleanup", async () => {
	const result = await sync({ failChunkAt: 1, fail: "delete", sources: [source("old"), source("prior", prefix() + row.id)] });
	assert.match(result.error?.message ?? "", /article 123 chunk 1\/1.*incomplete source/i);
	assert.doesNotMatch(result.error.message, /Chunk failed|Delete failed/);
	assert.deepEqual(result.deleted, ["source-1"]);
});

test("A reused source ID cannot receive chunks or be deleted on failure, even for the same article", async () => {
	const result = await sync({ sources: [source("source-1", prefix() + row.id)], failChunkAt: 1 });
	assert.match(result.error?.message ?? "", /source ID/i);
	assert.deepEqual(result.chunks, []);
	assert.deepEqual(result.deleted, []);
});

test("A repeated article must belong to every category that returned it, including when list rows lack category IDs", async () => {
	const config = { rootCategoryId: "10" };
	const sources = [source("old", prefix("ALL", tenant, "Zoho Desk", "root-10:category-10:children-true:permission-ALL") + "old")];
	for (const fields of [{ categoryId: "11" }, { category: { id: "11" } }, {}]) {
		const result = await sync({
			config, sources, list: () => ({ data: [{ ...row, ...fields }] }),
			detail: () => ({ ...article, categoryId: "11" })
		});
		assert.match(result.error?.message, /category/);
		assert.deepEqual(result.upserts, []);
		assert.deepEqual(result.deleted, []);
	}
	const valid = await sync({
		config, sources, list: ({ categoryId }) => ({ data: categoryId === "12" ? [] : [row] }),
		detail: () => ({ ...article, categoryId: "11" })
	});
	assert.ifError(valid.error);
	assert.equal(valid.upserts.length, 1);
	assert.deepEqual(valid.deleted, ["old"]);
});

test("Partial category trees and error-bearing records cannot authorize import or deletion", async () => {
	const config = { rootCategoryId: "10" };
	const sources = [source("old", prefix("ALL", tenant, "Zoho Desk", "root-10:category-10:children-true:permission-ALL") + "old")];
	for (const categories of [
		{ ...tree, children: [], hasMore: true }, { ...tree, error: "Tree incomplete" },
		{ ...tree, children: [{ ...tree.children[0], truncated: true }] },
		{ ...tree, children: [{ ...tree.children[0], success: false }] }
	]) {
		const result = await sync({ config, sources, categories, list: () => ({ data: [] }) });
		assert.match(result.error?.message, /incomplete/);
		assert.deepEqual(result.deleted, []);
		assert.ok(!result.requests.some(r => r.path === "/articles"));
	}
	for (const override of [{ error: "Content incomplete" }, { errors: ["Incomplete"] }, { success: false }]) {
		for (const options of [{ list: () => ({ data: [{ ...row, ...override }] }) }, { detail: () => ({ ...article, ...override }) }]) {
			const result = await sync({ ...options, sources: [source("old")] });
			assert.ok(result.error);
			assert.deepEqual(result.upserts, []);
			assert.deepEqual(result.deleted, []);
		}
	}
});

test("Explicit parent and root IDs must agree with the entire category hierarchy before importing", async () => {
	const config = { rootCategoryId: "10", categoryId: "12" };
	const sources = [source("old", prefix("ALL", tenant, "Zoho Desk", "root-10:category-12:children-true:permission-ALL") + "old")];
	const child = { ...tree.children[1], parentCategoryId: "11", rootCategoryId: "10" };
	const nested = { ...tree, parentCategoryId: null, children: [{ ...tree.children[0], parentCategoryId: "10", children: [child] }] };
	const options = { config, sources, detail: () => ({ ...article, categoryId: "12" }) };
	const valid = await sync({ ...options, categories: nested });
	assert.ifError(valid.error);
	assert.deepEqual(valid.deleted, ["old"]);
	for (const categories of [
		{ ...nested, rootCategoryId: "20" },
		{ ...nested, parentCategoryId: "11" },
		...[{ parentCategoryId: "10" }, { rootCategoryId: "20" }].map(override => ({
			...nested, children: [{ ...nested.children[0], children: [{ ...child, ...override }] }]
		}))
	]) {
		const result = await sync({ ...options, categories });
		assert.ok(!result.requests.some(r => r.path === "/articles"));
		assert.match(result.error?.message, /category/i);
		assert.deepEqual(result.upserts, []);
		assert.deepEqual(result.deleted, []);
	}
});

test("A row moving across an offset boundary prevents every deletion, including apparently stale sources", async () => {
	const rows = Array.from({ length: 51 }, (_, i) => ({ ...row, id: String(i + 1) }));
	let first = true;
	const result = await sync({
		config: { maxArticles: 100 }, sources: [source("old"), source("51")],
		list: ({ from, limit }) => {
			// Article 1 disappears after the first page. Article 51 shifts to offset 49.
			const data = (first ? rows : rows.slice(1)).slice(from, from + limit);
			first = false;
			return { data };
		},
		detail: id => ({ ...article, id })
	});
	assert.deepEqual(result.deleted, []);
	assert.ok(result.error);
	assert.deepEqual(result.requests.filter(r => r.path === "/articles").map(r => r.params.from), [0, 50, 0, 50]);
	assert.equal(result.upserts.length, 50);
	assert.equal(result.requests.filter(r => r.path.startsWith("/articles/")).length, 50);
});

test("A second complete, unchanged listing is required only when this scope has stale sources", async () => {
	for (const sources of [[], [source(row.id)], [source("manual", "")], [source("unrelated", prefix("ALL", tenant, "Other") + "old")]]) {
		const result = await sync({ sources });
		assert.ifError(result.error);
		assert.equal(result.requests.filter(r => r.path === "/articles").length, 1);
		assert.deepEqual(result.deleted, []);
	}
	const sources = [source("old"), source("older")];
	let reads = 0;
	const stable = await sync({
		sources, connection: { orgId: undefined },
		// JSON property order does not change the article listing.
		list: () => ({ data: [++reads === 1 ? row : Object.fromEntries(Object.entries(row).reverse())] })
	});
	assert.ifError(stable.error);
	assert.deepEqual(stable.deleted, ["old", "older"]);
	assert.equal(stable.requests.filter(r => r.path === "/organizations").length, 1);
	const listings = stable.requests.filter(r => r.path === "/articles");
	assert.equal(listings.length, 2);
	assert.deepEqual(listings[0], listings[1]);
	assert.equal(stable.upserts.length, 1);
	assert.equal(stable.chunks.length, 1);
	for (const confirmation of [
		() => ({ data: [] }), () => ({ data: [{ ...row, latestPublishedVersion: "1.1" }] }),
		() => ({ data: [row, { ...row, id: "456" }] }), () => ({ data: [row, row] }),
		() => ({ data: [row], hasMore: true }), () => { throw new Error("Offline failure"); }
	]) {
		let calls = 0;
		const result = await sync({ sources, config: { maxArticles: 1 }, list: () => ++calls === 1 ? { data: [row] } : confirmation() });
		assert.deepEqual(result.deleted, []);
		assert.ok(result.error);
		assert.equal(calls, 2);
		assert.equal(result.upserts.length, 1);
	}
});

test("A changed, incomplete or ambiguous category tree blocks cleanup even when article lists are empty", async () => {
	const sources = [source("old", prefix("ALL", tenant, "Zoho Desk", "root-10:category-11:children-true:permission-ALL") + "old")];
	for (const [selection, confirmation] of [
		[{ categoryId: "11" }, { ...tree, children: [{ ...tree.children[1], children: [tree.children[0]] }] }],
		[{ categoryId: "11" }, { ...tree, children: [{ ...tree.children[0], children: undefined }] }],
		[{ categoryPath: "A" }, { ...tree, children: [tree.children[0], { ...tree.children[1], name: "A" }] }],
		[{ categoryPath: "A" }, { ...tree, truncated: true }]
	]) {
		let reads = 0;
		const result = await sync({
			config: { rootCategoryId: "10", ...selection }, sources,
			categories: () => ++reads === 1 ? tree : confirmation, list: () => ({ data: [] })
		});
		assert.deepEqual(result.deleted, []);
		assert.ok(result.error);
		assert.equal(reads, 2);
	}
});

test("Ambiguous Cognigy source IDs cannot authorize deletion of any candidate", async () => {
	for (const ambiguous of [
		source("candidate", prefix() + row.id), source("candidate", ""), source("other", prefix() + "candidate"),
		source("", prefix() + "missing"), source("source-1") // ID returned by this import's first upsert
	]) {
		const result = await sync({ sources: [source("old"), source("candidate"), ambiguous] });
		assert.deepEqual(result.deleted, []);
		assert.ok(result.error);
	}
});

test("Category ID ignores a saved path without a root only when descendants are excluded", async () => {
	const config = { categoryId: "11", includeChildCategories: false };
	const selected = await resolveArticleScope(tenant, { ...config, categoryPath: "Old / Name" });
	assert.deepEqual(selected.categoryIds, ["11"]);
	assert.deepEqual(selected, await resolveArticleScope(tenant, config));
	await assert.rejects(resolveArticleScope(tenant, { categoryPath: "Old / Name" }), /Category Path/);
	await assert.rejects(resolveArticleScope(tenant, { categoryId: "11", categoryPath: "Old / Name" }), /Include Child Categories/);
});

test("category selections cannot silently broaden or switch to a renamed root", async () => {
	const renamed = { ...tree, name: "Sales" };
	const options = { config: { rootCategoryName: "Help" }, categories: renamed, list: () => ({ data: [] }) };
	const mismatched = await sync(options);
	assert.match(mismatched.error?.message ?? "", /selected root/);
	assert.ok(!mismatched.requests.some(r => r.path === "/articles"));
	const translated = await sync({ ...options, categories: { ...renamed, translations: [{ name: " Help " }] } });
	assert.ifError(translated.error);
	const exact = await sync({ ...options, config: { ...options.config, rootCategoryId: "10" } });
	assert.ifError(exact.error);
	const empty = await sync({ config: { rootCategoryId: "10", categoryPath: "// /" }, list: () => ({ data: [] }) });
	assert.ok(empty.error);
	assert.ok(!empty.requests.some(r => r.path === "/articles"));
});

test("A named root must have consistent ancestry and resolve uniquely again before deletion", async () => {
	const config = { rootCategoryName: "Help" };
	const sources = [source("old", prefix("ALL", tenant, "Zoho Desk", "root-10:category-10:children-true:permission-ALL") + "old")];
	const options = { config, sources, list: () => ({ data: [] }) };
	for (const override of [{ rootCategoryId: "20" }, { parentCategoryId: "20" }]) {
		const result = await sync({ ...options, roots: () => [{ ...tree, ...override }] });
		assert.ok(!result.requests.some(r => r.path === "/articles"));
		assert.match(result.error?.message, /category/i);
		assert.deepEqual(result.deleted, []);
	}
	let reads = 0;
	const ambiguous = await sync({ ...options, roots: () => ++reads === 1 ? [tree] : [tree, { ...tree, id: "20" }] });
	assert.match(ambiguous.error?.message, /ambiguous/i);
	assert.deepEqual(ambiguous.deleted, []);
	assert.equal(reads, 2);
});
