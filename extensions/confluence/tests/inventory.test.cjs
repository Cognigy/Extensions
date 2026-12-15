const { test } = require("node:test");
const assert = require("node:assert/strict");
const { getSpacePages } = require("../build/knowledge-connectors/helper/space");
const { listUnique } = require("../build/pagination");
const site = "https://example.atlassian.net";
const {
	labelSelection,
} = require("../build/knowledge-connectors/helper/labelSelection");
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

const searchPath = "/wiki/rest/api/content/search";
const filter = labelSelection(["published"], ["internal"]);
function filteredInventory(n, spaceId) {
	return getSpacePages(
		{
			base: site,
			async get(route, params) {
				if (route.endsWith("/spaces"))
					return { data: { results: [{ id: "10", key: "DOC" }] } };
				assert.equal(route, searchPath);
				const start = Number(params.get("cursor") || 0);
				const limit = Number(params.get("limit"));
				const results = Array.from(
					{ length: Math.min(limit, n - start) },
					(_, i) => ({
						id: String(start + i + 1),
						title: "Page",
						type: "page",
						status: "current",
						...(spaceId !== undefined && {
							space: { id: spaceId, key: "DOC" },
						}),
					}),
				);
				const next = start + limit < n ? `?cursor=${start + limit}` : undefined;
				return {
					data: {
						results,
						size: results.length,
						limit,
						_links: next ? { next } : {},
					},
				};
			},
		},
		"DOC",
		filter,
	);
}
for (const n of [99, 100, 101, 200, 201]) {
	test(`Complete v1 filtered search, standard cursor response, ${n} pages`, async () => {
		assert.equal((await filteredInventory(n)).length, n);
	});
}
test("Matching space IDs across REST v1 (number) and v2 (string)", async () => {
	assert.equal((await filteredInventory(1, 10)).length, 1);
});
for (const id of [
	11,
	"10.0",
	"10abc",
	-1,
	10.1,
	null,
	Number.MAX_SAFE_INTEGER + 1,
]) {
	test(`reject a mismatched or invalid v1 space ID ${id}`, async () => {
		await assert.rejects(filteredInventory(1, id), /different space/);
	});
}
test("Missing v1 continuation with explicit hasMore still fails safely", async () => {
	const client = {
		base: site,
		async get(route) {
			if (route.endsWith("/spaces"))
				return { data: { results: [{ id: "10", key: "DOC" }] } };
			return { data: { results: [page], hasMore: true } };
		},
	};
	await assert.rejects(getSpacePages(client, "DOC", filter), /Incomplete/);
});
