const assert = require("node:assert/strict");
const { test } = require("node:test");
const { syncPages } = require("../build/knowledge-connectors/sync");
const { makePdf } = require("./pdf-fixture.cjs");

// Keep source metadata and actual chunks separate across syncs, as when a
// provider reserves the requested chunk count before accepting any text.
function store(options = {}) {
	const sources = new Map(),
		chunks = new Map(),
		writes = [],
		deleted = [];
	const pages = [
		{ id: "1", title: "Guide" },
		{ id: "2", title: "Other" },
	];
	let label = "news";
	const client = {
		async get(path) {
			if (path.endsWith("/attachments"))
				return {
					data: {
						results: path.endsWith("/1/attachments")
							? [
									{
										id: "att9",
										title: "Guide.pdf",
										mediaType: "application/pdf",
									},
								]
							: [],
					},
				};
			const id = path.split("/").pop();
			return {
				data: {
					id,
					status: "current",
					_links: { webui: `/pages/${id}` },
					labels: {
						results: [{ name: label, prefix: "global", id: "5" }],
						meta: { hasMore: false },
					},
					body: {
						storage: {
							value:
								id === "1"
									? "<p>First</p><h2>Section</h2><p>Second</p>"
									: "<p>Other</p>",
						},
					},
				},
			};
		},
		async download() {
			return makePdf("First sheet", "Second sheet");
		},
	};
	const api = {
		async upsertKnowledgeSource(source) {
			const key = source.externalIdentifier;
			const old = sources.get(key);
			if (
				key === "1" &&
				options.rejectMarker &&
				source.description.startsWith("[Confluence]")
			)
				throw new Error("private marker rejection");
			const same =
				old &&
				old.contentHashOrTimestamp === source.contentHashOrTimestamp &&
				old.chunkCount === source.chunkCount;
			if (options.decline === key) return null;
			const finalizing =
				key === "1" &&
				old?.description.startsWith("[Confluence]") &&
				!source.description.startsWith("[Confluence]");
			if (finalizing && options.completion === "rejected")
				throw new Error("private completion error");
			sources.set(key, { ...source, knowledgeSourceId: key });
			if (finalizing && options.completion === "lost")
				throw new Error("private completion error");
			if (same) return null;
			chunks.set(key, []);
			return { knowledgeSourceId: key };
		},
		async createKnowledgeChunk({ knowledgeSourceId: key, text }) {
			const rows = chunks.get(key);
			writes.push(key);
			if (options.fail === key && rows.length === 1) {
				if (options.acceptBeforeError) rows.push(text);
				throw new Error("private write error");
			}
			rows.push(text);
		},
		async deleteKnowledgeSource({ knowledgeSourceId }) {
			deleted.push(knowledgeSourceId);
			sources.delete(knowledgeSourceId);
		},
	};
	const run = () =>
		syncPages({
			client,
			api,
			pages,
			site: "https://example.atlassian.net",
			configuredTags: ["docs"],
			includePdfs: !!options.pdf,
			syncLabels: true,
			currentSources: Array.from(sources.values(), (s) => ({ ...s })),
		});
	return {
		run,
		sources,
		chunks,
		writes,
		deleted,
		setLabel(v) {
			label = v;
		},
	};
}

for (const id of ["1", "pdf:1:9"]) {
	test(`rebuild only the interrupted source, then skip unchanged chunks for ${id}`, async () => {
		const opts = { fail: id, pdf: id !== "1" };
		const { run, sources, chunks, writes, deleted, setLabel } = store(opts);
		sources.set("old", {
			knowledgeSourceId: "old",
			externalIdentifier: "old",
		});
		await assert.rejects(run(), /chunk 2\/2.*write failed/);
		assert.deepEqual(deleted, []);
		assert.equal(chunks.get(id).length, 1);
		assert.equal(sources.get(id).chunkCount, 2);
		assert.match(sources.get(id).description, /Incomplete chunk write/);
		const firstHash = sources.get(id).contentHashOrTimestamp;
		assert.equal(chunks.get("2").length, 1);
		writes.length = 0;
		opts.fail = undefined;
		await run();
		assert.deepEqual(writes, [id, id]);
		assert.deepEqual(deleted, ["old"]);
		assert.equal(new Set(chunks.get(id)).size, 2);
		assert.equal(chunks.get(id).length, 2);
		assert.doesNotMatch(sources.get(id).description, /Incomplete/);
		const repaired = sources.get(id).contentHashOrTimestamp;
		assert.notEqual(repaired, firstHash);
		setLabel("updated");
		await run();
		assert.equal(sources.get(id).contentHashOrTimestamp, repaired);
		assert.deepEqual(sources.get(id).tags, ["docs", "updated"]);
		assert.deepEqual(writes, [id, id]);
	});
}

test("repeated rejected writes, including a lost acknowledgement, never append duplicate chunks", async () => {
	const opts = { fail: "1", acceptBeforeError: true };
	const { run, sources, chunks, writes } = store(opts);
	for (let i = 0; i < 3; i++) {
		await assert.rejects(run(), /chunk 2\/2/);
		assert.equal(chunks.get("1").length, 2);
		assert.equal(writes.filter((s) => s === "1").length, 2 * (i + 1));
	}
	opts.fail = undefined;
	await run();
	const hash = sources.get("1").contentHashOrTimestamp;
	await run();
	assert.equal(writes.filter((s) => s === "1").length, 8);
	assert.equal(sources.get("1").contentHashOrTimestamp, hash);
	assert.equal(chunks.get("1").length, 2);
});

test("an older partial source with no marker and a mismatched count is rebuilt once", async () => {
	const { run, sources, chunks, writes } = store();
	await run();
	const old = sources.get("1");
	old.chunkCount = 1;
	chunks.get("1").pop();
	writes.length = 0;
	await run();
	assert.notEqual(
		sources.get("1").contentHashOrTimestamp,
		old.contentHashOrTimestamp,
	);
	await run();
	assert.deepEqual(writes, ["1", "1"]);
	assert.equal(chunks.get("1").length, 2);
});

test("a declined rebuild is never accepted as unchanged and suppresses cleanup", async () => {
	const opts = { fail: "1" };
	const { run, sources, deleted } = store(opts);
	await assert.rejects(run());
	opts.fail = undefined;
	opts.decline = "1";
	sources.set("old", { knowledgeSourceId: "old", externalIdentifier: "old" });
	await assert.rejects(
		run(),
		/Cleanup skipped.*incomplete source rebuild failed/,
	);
	assert.deepEqual(deleted, []);
});

test("if the first pending write fails, keep processing and tell the operator", async () => {
	const { run, chunks, deleted } = store({ fail: "1", rejectMarker: true });
	await assert.rejects(run(), (err) => {
		assert.match(err.message, /Cleanup skipped.*source write/);
		assert.doesNotMatch(err.message, /private/);
		return true;
	});
	assert.ok(!chunks.has("1"));
	assert.equal(chunks.get("2").length, 1);
	assert.deepEqual(deleted, []);
});
for (const completion of ["rejected", "lost"]) {
	test(`reconcile ${completion} completion without duplicate chunks`, async () => {
		const options = { completion };
		const { run, sources, chunks, writes, deleted } = store(options);
		sources.set("old", {
			externalIdentifier: "old",
			knowledgeSourceId: "old",
			description: "old",
		});
		await assert.rejects(
			run(),
			/1 written.*1 failed.*Cleanup skipped.*completion confirmation/,
		);
		assert.deepEqual(deleted, []);
		assert.equal(chunks.get("1").length, 2);
		assert.equal(
			sources.get("1").description.startsWith("[Confluence]"),
			completion === "rejected",
		);
		const original = [...chunks.get("1")];
		options.completion = undefined;
		await run();
		assert.deepEqual(deleted, ["old"]);
		assert.deepEqual(chunks.get("1"), original);
		assert.equal(
			writes.filter((key) => key === "1").length,
			completion === "lost" ? 2 : 4,
		);
		const count = writes.length;
		await run();
		assert.equal(writes.length, count);
		assert.doesNotMatch(sources.get("1").description, /Incomplete/);
	});
}
