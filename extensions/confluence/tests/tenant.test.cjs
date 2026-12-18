const { test } = require("node:test");
const assert = require("node:assert/strict");
const extension = require("../build/module").default;
const connector = extension.knowledge[0];
const site = "https://example.atlassian.net";
const alias = "https://old.atlassian.net";
const cloudId = "11111111-2222-4333-8444-555555555555";
const domain = `https://api.atlassian.com/ex/confluence/${cloudId}`;
const connection = { domain, email: "mock@example.test", key: "dummy" };
const page = {
	id: "1",
	title: "Page",
	status: "current",
	type: "page",
	spaceId: "19",
};
function fixture(t, options = {}) {
	const calls = [],
		writes = [],
		chunks = [],
		removed = [];
	t.mock.method(globalThis, "fetch", async (raw, init) => {
		const url = new URL(raw);
		calls.push({
			url,
			auth: !!init.headers?.Authorization,
			redirect: init.redirect,
		});
		if (url.pathname === "/_edge/tenant_info")
			return options.deny
				? new Response("", { status: 403 })
				: Response.json({
						cloudId:
							options.mismatch && url.origin === site
								? cloudId.replace(/^1/, "0")
								: cloudId,
					});
		if (url.pathname.endsWith("/spaces"))
			return Response.json({ results: [{ id: "19", key: "DOC" }] });
		if (
			url.pathname.endsWith("/descendants") ||
			url.pathname.endsWith("/19/pages")
		)
			return Response.json({ results: [page] });
		return Response.json({
			...page,
			...options.detail,
			body: { storage: { value: "<p>Text</p>" } },
			_links: options.links ?? {
				base: `${alias}/wiki`,
				webui: `${alias}/wiki/spaces/DOC/pages/1`,
			},
		});
	});
	const run = () =>
		connector.function({
			api: {
				async upsertKnowledgeSource(s) {
					writes.push(s);
					return writes.length === 1 ? { knowledgeSourceId: "1" } : null;
				},
				async createKnowledgeChunk(c) {
					chunks.push(c);
				},
				async deleteKnowledgeSource(s) {
					removed.push(s);
				},
			},
			config: {
				connection,
				useCloudGateway: true,
				confluenceUrl: `${site}/wiki/spaces/DOC/pages/1`,
				descendants: false,
				sourceTags: [],
				...options.config,
			},
			sources: [{ knowledgeSourceId: "9", externalIdentifier: "old" }],
		});
	return { run, calls, writes, chunks, removed };
}
for (const config of [
	{},
	{ confluenceUrl: `${site}/wiki/spaces/DOC/folder/5` },
	{ spaceKey: "DOC", confluenceUrl: site },
]) {
	test(`an alias verified once uses only anonymous discovery for ${JSON.stringify(config)}`, async (t) => {
		const h = fixture(t, { config });
		await h.run();
		assert.deepEqual(
			h.calls.filter((c) => !c.auth).map((c) => c.url.href),
			[site, alias].map((s) => `${s}/_edge/tenant_info`),
		);
		assert.ok(
			h.calls.every(
				(c) =>
					c.redirect === "error" &&
					(!c.auth || c.url.href.startsWith(`${domain}/wiki/`)),
			),
		);
		assert.equal(h.chunks[0].data.url, `${site}/wiki/spaces/DOC/pages/1`);
		assert.equal(h.writes.length, 2);
		assert.match(h.writes[0].description, /Incomplete/);
		assert.doesNotMatch(h.writes[1].description, /Incomplete/);
	});
}
for (const setting of ["mismatch", "deny"])
	test(`fail before authentication on tenant ${setting}`, async (t) => {
		const h = fixture(t, { [setting]: true });
		await assert.rejects(h.run());
		assert.deepEqual(
			h.calls.map((c) => c.auth),
			[false],
		);
		assert.deepEqual([...h.writes, ...h.chunks, ...h.removed], []);
	});
for (const links of [
	{ webui: "//other.invalid/path" },
	{ webui: "https://other.invalid/wiki" },
	{ base: `${domain.replace(cloudId, cloudId.replace(/^1/, "0"))}/wiki` },
	{ webui: "http://example.atlassian.net/wiki" },
])
	test(`refuse unexpected site metadata ${JSON.stringify(links)}`, async (t) => {
		const h = fixture(t, { links });
		await assert.rejects(h.run());
		assert.ok(
			h.calls.every((c) =>
				[site, "https://api.atlassian.com"].includes(c.url.origin),
			),
		);
		assert.equal(h.writes.length + h.chunks.length + h.removed.length, 0);
	});
for (const status of [undefined, "archived", "draft"])
	test(`unfiltered import requires current status, got ${status}`, async (t) => {
		const h = fixture(t, { detail: { status } });
		await assert.rejects(h.run(), /Cleanup skipped/);
		assert.equal(h.writes.length + h.removed.length, 0);
	});
