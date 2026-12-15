const { test } = require("node:test");
const assert = require("node:assert/strict");
const { getSpacePages } = require("../build/knowledge-connectors/helper/space");
const { listUnique } = require("../build/pagination");
const site = "https://example.atlassian.net";
const page = { id: "1", title: "Guide", spaceId: "10", status: "current" };

for (const n of [249, 250, 251, 500, 501]) {
	test(`Complete v2 space listing without an extra continuation, ${n} pages`, async () => {
		const client = {
			async get(route, params) {
				if (route.endsWith("/spaces"))
					return { data: { results: [{ id: "10", key: "DOC" }] } };
				const index = Number(params.get("cursor") || 0);
				const size = Number(params.get("limit"));
				const next =
					index + size < n
						? `/wiki/api/v2/spaces/10/pages?limit=${size}&cursor=${index + size}`
						: undefined;
				return {
					data: {
						results: Array.from(
							{ length: Math.min(size, n - index) },
							(_, i) => ({ ...page, id: String(i + 1 + index) }),
						),
						_links: { base: `${site}/wiki`, ...(next && { next }) },
					},
					link: next ? `<${next}>; rel="next"` : null,
				};
			},
		};
		const items = await getSpacePages(client, "DOC");
		assert.equal(items.length, n);
		assert.equal(items.at(-1).id, String(n));
	});
}

for (const failure of ["changed", "offline", "total", "flag"])
	test(`second inventory rejects ${failure}`, async () => {
		const limits = [];
		const client = {
			async get(_, params) {
				limits.push(params.get("limit"));
				if (limits.length === 1) return { data: { results: [page], limit: 1 } };
				if (failure === "offline") throw Error("offline");
				return {
					data: {
						results: [{ ...page, id: failure === "changed" ? "2" : "1" }],
						...(failure === "total" ? { total: 2, totalSize: 1 } : {}),
						...(failure === "flag" ? { hasMore: "false" } : {}),
					},
				};
			},
		};
		await assert.rejects(
			listUnique(
				client,
				"/wiki/api/v2/pages",
				new URLSearchParams({ limit: 1 }),
				{ complete: true },
				() => {},
			),
			/Incomplete|offline/,
		);
		assert.deepEqual(limits, ["1", "2"]);
	});
test("a server ignoring the requested smaller page size cannot confirm a full batch", async () => {
	const client = {
		async get() {
			return { data: { results: [page, { ...page, id: "2" }] } };
		},
	};
	await assert.rejects(
		listUnique(
			client,
			"/wiki/api/v2/pages",
			new URLSearchParams({ limit: 2 }),
			{ complete: true },
			() => {},
		),
		/Incomplete/,
	);
});
