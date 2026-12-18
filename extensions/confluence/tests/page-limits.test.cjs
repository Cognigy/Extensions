const assert = require("node:assert/strict");
const mod = require("../build/module").default;
const gateway =
	"https://api.atlassian.com/ex/confluence/11111111-2222-3333-4444-555555555555";
const site = "https://example.atlassian.net";
const connection = {
	domain: gateway,
	email: "user@example.com",
	key: "test-secret",
};
const node = mod.nodes.find((n) => n.type === "getAllPages");
const connector = mod.knowledge[0];
async function run(options) {
	let output;
	const api = {
		addToContext(_k, v) {
			output = v;
		},
		addToInput(_k, v) {
			output = v;
		},
	};
	await node.function({
		config: { connection, space: "DOC", ...options },
		cognigy: { api },
	});
	assert.ok(Array.isArray(output), String(output));
	assert.ok(Buffer.byteLength(JSON.stringify(output)) <= 450000);
	return output;
}
(async () => {
	const calls = [];
	global.fetch = async (u) => {
		const url = new URL(u),
			p = url.searchParams;
		calls.push(p);
		const start = Number(p.get("cursor")),
			limit = Number(p.get("limit"));
		return Response.json({
			_links: { base: `${site}/wiki`, next: `?cursor=${start + 10}` },
			results: Array.from({ length: Math.min(limit, 10) }, (_, i) => ({
				id: String(start + i),
				title: "Test",
				_links: { webui: `/spaces/DOC/pages/${start + i}` },
				body: { storage: { value: "🌷".repeat(6000) } },
			})),
		});
	};
	const a = await run({ includeContent: false });
	assert.equal(a.length, 5);
	assert(!a[0].htmlBody);
	assert.equal(calls[0].get("limit"), "5");
	assert.equal(calls[0].get("expand"), null);
	assert.match(calls[0].get("cql"), /space="DOC"/);
	assert.equal(a[0].webLink, `${site}/wiki/spaces/DOC/pages/0`);
	const b = await run({
		storeLocation: "context",
		includeContent: true,
		maxResults: 30,
	});
	assert.equal(b.length, 30);
	assert.equal(b[29].id, "29");
	assert.equal(b[0].htmlBody, "🌷".repeat(5000));
	assert(b[29].contentTruncated);
	assert.equal(calls[1].get("expand"), "body.storage");
	console.log("UTF8 bytes", Buffer.byteLength(JSON.stringify(b)));
	const c = await run({
		includeContent: true,
		maxCharacters: 2,
		maxResults: 1,
	});
	assert.equal(c[0].htmlBody, "🌷🌷");
	const urls = [];
	global.fetch = async (u, init) => {
		urls.push(u);
		if (u === `${site}/_edge/tenant_info`) {
			assert.equal(init.headers, undefined);
			return Response.json({
				cloudId: new URL(gateway).pathname.split("/").pop(),
			});
		}
		return Response.json(
			{
				errors: [
					{
						detail:
							"Page unavailable user@example.com test-secret Authorization: Basic hidden",
					},
				],
			},
			{ status: 404 },
		);
	};
	const config = {
		connection,
		confluenceUrl: `${site}/wiki/spaces/DOC/pages/123`,
		useCloudGateway: true,
	};
	await assert.rejects(
		connector.function({ config, sources: [], api: {} }),
		(e) => {
			assert.match(e.message, /404 GET/);
			assert(e.message.includes(`${gateway}/wiki/api/v2/pages/123`));
			assert.match(e.message, /Page unavailable/);
			assert.doesNotMatch(e.message, /user@|test-secret|hidden/);
			return true;
		},
	);
	assert.deepEqual(urls, [
		`${site}/_edge/tenant_info`,
		`${gateway}/wiki/api/v2/pages/123`,
	]);
	console.log("Get All Pages and gateway checks passed");
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
