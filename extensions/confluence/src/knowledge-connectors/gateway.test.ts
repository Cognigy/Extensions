import * as assert from "node:assert/strict";
import { test } from "node:test";
import { confluenceConnector } from "./confluenceConnector";

const id = "11111111-2222-3333-4444-555555555555";
const site = "https://example.atlassian.net";
const prefix = `https://api.atlassian.com/ex/confluence/${id}/wiki/api/v2/pages/`;
const chunks: any[] = [];
const run = () =>
	confluenceConnector.function({
		sources: [],
		config: {
			useCloudGateway: true,
			connection: { email: "user", key: "test" },
			confluenceUrl: `${site}/wiki/spaces/X/pages/123`,
			descendants: true,
			sourceTags: [],
		},
		api: {
			upsertKnowledgeSource: async (s: any) =>
				s.description.startsWith("[Confluence]")
					? { knowledgeSourceId: "1" }
					: null,
			createKnowledgeChunk: async (c: any) => {
				chunks.push(c);
			},
		},
	} as any);
test("Cloud discovery once, pagination, authenticated requests and source links", async (t) => {
	const calls: string[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
		calls.push(url);
		if (url === `${site}/_edge/tenant_info`) {
			assert.ok(!opts.headers);
			return Response.json({ cloudId: id });
		}
		assert.ok(url.startsWith(prefix));
		assert.equal(
			new Headers(opts.headers).get("Authorization"),
			`Basic ${Buffer.from("user:test").toString("base64")}`,
		);
		if (url.includes("cursor="))
			return Response.json({
				results: [{ type: "page", id: "456", title: "Child" }],
			});
		if (url.includes("descendants"))
			return Response.json({
				results: [],
				_links: { next: "/wiki/api/v2/pages/123/descendants?cursor=abc" },
			});
		if (url.includes("body-format"))
			return Response.json({
				id: new URL(url).pathname.split("/").pop(),
				status: "current",
				body: { storage: { value: "<h1>Title</h1><p>Sample</p>" } },
				_links: {
					webui: `/spaces/X/pages/${url.split("/").pop()?.split("?")[0]}`,
				},
			});
		return Response.json({ id: "123", title: "Parent" });
	});
	await run();
	assert.equal(calls.length, 6);
	assert.deepEqual(
		chunks.map((c) => c.data.url),
		[`${site}/wiki/spaces/X/pages/123`, `${site}/wiki/spaces/X/pages/456`],
	);
});
test("Invalid tenant stops before authentication", async (t) => {
	const f = t.mock.method(globalThis, "fetch", async () =>
		Response.json({ cloudId: "invalid" }),
	);
	await assert.rejects(run, /Invalid Atlassian Cloud ID/);
	assert.equal(f.mock.callCount(), 1);
});
test("Gateway 401 surfaces without fallback", async (t) => {
	const f = t.mock.method(globalThis, "fetch", async (url: string) =>
		url.startsWith(site)
			? Response.json({ cloudId: id })
			: new Response(null, { status: 401 }),
	);
	await assert.rejects(run, /401/);
	assert.equal(f.mock.callCount(), 2);
});
