const assert = require("node:assert/strict");
const node = require("../build/module").default.nodes.find(
	(n) => n.type === "search",
);
assert(node.form.some((f) => f.key === "spaceKeys"));
assert(
	node.fields.some(
		(f) =>
			f.key === "spaceKeys" && f.type === "cognigyText" && !f.params.required,
	),
);
(async () => {
	for (const [spaceKeys, filter] of [
		[undefined, ""],
		["", ""],
		["  ", ""],
		[" DOC ", 'space="DOC" and '],
		["DOC, HR,IT, HR, ", 'space in ("DOC", "HR", "IT") and '],
		["3X,4Y", 'space in ("3X", "4Y") and '],
		["IT,IT", 'space="IT" and '],
		[", ,", null],
		['HR" or type=blogpost', null],
	]) {
		let cql, result;
		global.fetch = async (u) => {
			cql = new URL(u).searchParams.get("cql");
			return Response.json({ results: [] });
		};
		await node.function({
			config: {
				connection: {
					domain: "https://example.atlassian.net",
					email: "a",
					key: "b",
				},
				query: "A&B",
				spaceKeys,
			},
			cognigy: {
				api: {
					addToInput(_k, v) {
						result = v;
					},
				},
			},
		});
		if (filter === null) {
			assert.equal(cql, undefined);
			assert.match(result, /Space Keys/);
		} else {
			assert.equal(
				cql,
				"type=page and " + filter + 'text~"A&B" order by id asc',
			);
			assert.deepEqual(result.results, []);
		}
	}
	console.log("9 space filter checks passed");
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
