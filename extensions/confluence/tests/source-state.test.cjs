const { test } = require("node:test");
const assert = require("node:assert/strict");
const { syncPages } = require("../build/knowledge-connectors/sync");
const { makePdf } = require("./pdf-fixture.cjs");
const site = "https://example.atlassian.net";
const page = { id: "1", title: "Guide", spaceId: "10", status: "current" };
const full = (base, label = "first") => ({
	...page,
	body: { storage: { value: "<p>Example</p>" } },
	_links: { base: `${base}/wiki`, webui: "/spaces/DOC/pages/1" },
	labels: {
		meta: { hasMore: false },
		results: [{ name: label, prefix: "global", id: "6" }],
	},
});
const options = {
	pages: [page],
	site,
	syncLabels: false,
	includePdfs: false,
	configuredTags: [],
	currentSources: [],
};

test("Remove only the previous PDF after a complete textless replacement", async () => {
	const stored = new Map();
	let label = "first",
		pdfText = "Readable";
	const api = {
		async upsertKnowledgeSource(s) {
			const id = s.externalIdentifier;
			const previous = stored.get(id);
			stored.set(id, { ...s, knowledgeSourceId: id });
			return previous?.contentHashOrTimestamp === s.contentHashOrTimestamp &&
				previous.chunkCount === s.chunkCount
				? null
				: { knowledgeSourceId: id };
		},
		async createKnowledgeChunk() {},
		async deleteKnowledgeSource({ knowledgeSourceId }) {
			stored.delete(knowledgeSourceId);
		},
	};
	const client = {
		async get(route) {
			return {
				data: route.endsWith("/attachments")
					? { results: [{ id: "att91", title: "Manual.pdf" }] }
					: full(site, label),
			};
		},
		async download() {
			return makePdf(pdfText);
		},
	};
	const run = () =>
		syncPages({
			...options,
			api,
			client,
			includePdfs: true,
			syncLabels: true,
			currentSources: [...stored.values()],
		});
	await run();
	assert.deepEqual(stored.get("pdf:1:91").tags, ["first"]);
	label = "second";
	pdfText = "";
	await run();
	assert.deepEqual(stored.get("1").tags, ["second"]);
	assert.equal(stored.has("pdf:1:91"), false);
});

test("If the initial upsert succeeds remotely but loses its reply, the next sync should fill in missing chunks", async () => {
	let source,
		actual = 0,
		calls = 0;
	const api = {
		async upsertKnowledgeSource(s) {
			const same =
				source?.contentHashOrTimestamp === s.contentHashOrTimestamp &&
				source?.chunkCount === s.chunkCount;
			source = { ...s, knowledgeSourceId: "1" };
			if (!same) actual = 0;
			if (calls++ === 0)
				throw new Error("Missing acknowledgement after accepted metadata");
			return same ? null : { knowledgeSourceId: "1" };
		},
		async createKnowledgeChunk() {
			actual++;
		},
	};
	const run = () =>
		syncPages({
			...options,
			api,
			client: {
				async get() {
					return { data: full(site) };
				},
			},
			currentSources: source ? [source] : [],
		});
	await assert.rejects(run());
	assert.equal(actual, 0);
	await run();
	assert.equal(source.chunkCount, 1);
	assert.equal(
		actual,
		source.chunkCount,
		"Sync reported success with an empty source",
	);
});
