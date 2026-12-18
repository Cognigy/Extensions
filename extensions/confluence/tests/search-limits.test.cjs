const assert = require("node:assert/strict");
const node = require("../build/module").default.nodes.find(
	(n) => n.type === "search",
);
const domain =
	"https://api.atlassian.com/ex/confluence/11111111-2222-3333-4444-555555555555";
async function run(options, results) {
	let target, output, url;
	global.fetch = async (u) => {
		url = new URL(u);
		return Response.json({ results, size: results.length });
	};
	const api = {
		addToInput(k, v) {
			target = k;
			output = v;
		},
		addToContext(k, v) {
			target = k;
			output = v;
		},
	};
	await node.function({
		config: {
			inputKey: "in",
			contextKey: "ctx",
			connection: { domain, email: "example", key: "dummy" },
			query: "A&B",
			includeContent: false,
			...options,
		},
		cognigy: { api },
	});
	assert.equal(target, options.storeLocation === "context" ? "ctx" : "in");
	assert.ok(Buffer.byteLength(JSON.stringify(output)) <= 450000);
	assert.equal(
		url.origin + url.pathname,
		`${domain}/wiki/rest/api/content/search`,
	);
	assert.equal(
		url.searchParams.get("cql"),
		'type=page and text~"A&B" order by id asc',
	);
	assert.equal(url.searchParams.get("limit"), String(options.maxResults ?? 5));
	assert.equal(
		url.searchParams.get("expand"),
		options.includeContent ? "body.storage" : null,
	);
	return output;
}
(async () => {
	const pages = Array.from({ length: 30 }, (_, id) => ({
		id,
		title: "Test",
		body: { storage: { value: "🌷".repeat(6000) } },
	}));
	const a = await run({}, pages);
	assert.equal(a.size, 5);
	assert(!a.results[0].body);
	const b = await run(
		{ includeContent: true, storeLocation: "context" },
		pages,
	);
	assert.equal(b.results[0].body.storage.value, "🌷".repeat(5000));
	const c = await run(
		{ includeContent: true, maxResults: 2, maxCharacters: 3 },
		pages,
	);
	assert.equal(c.size, 2);
	assert.equal(c.results[0].body.storage.value, "🌷🌷🌷");
	for (const storeLocation of ["context", "input"]) {
		const d = await run(
			{ includeContent: true, maxResults: 30, storeLocation },
			pages,
		);
		assert.equal(d.truncated, true);
		assert.equal(d.size, 30);
		console.log(storeLocation, Buffer.byteLength(JSON.stringify(d)));
	}
	assert.equal((await run({}, [])).size, 0);
	console.log("Search checks passed");
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
