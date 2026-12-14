const assert = require("node:assert/strict");
const { test } = require("node:test");
const { nodes } = require("../build/module").default;

const connection = {
	domain: "https://example.atlassian.net",
	email: "demo@example.test",
	key: "test-secret",
};
const query = 'private-query "A" & B';
const html =
	'<h1>Review &amp; edit</h1><p>Hello <strong>team</strong>. See <a href="https://example.test/a">notes</a>.</p><script>hiddenScript</script>';
const page = (value = html, id = "11") => ({
	id,
	title: "private-title",
	body: {
		storage: { value, representation: "storage" },
		view: { value: "private-view" },
	},
});
const find = (type) =>
	nodes.find((node) => node.type === type[0].toLowerCase() + type.slice(1));
const configs = {
	GetPage: { page: "11" },
	GetAllPages: { space: "HR" },
	Search: { query },
};

async function execute(t, type, config, respond) {
	const requests = [];
	const writes = [];
	const mock = t.mock.method(globalThis, "fetch", async (url) => {
		requests.push(new URL(url).searchParams);
		return Response.json(
			respond?.(requests.length) ??
				(type === "GetPage" ? page() : { results: [page()] }),
		);
	});
	try {
		await find(type).function({
			config: { connection, debugMode: true, ...configs[type], ...config },
			cognigy: {
				api: { addToInput: (key, value) => writes.push({ key, value }) },
			},
		});
	} finally {
		mock.mock.restore();
	}
	assert.equal(writes.length, 2);
	assert.equal(writes[1].key, "confluence.debug");
	const [{ value: result }, { value: debug }] = writes;
	assert.equal(debug.responseBytes, Buffer.byteLength(JSON.stringify(result)));
	assert.ok(debug.responseBytes <= 450000);
	assert.doesNotMatch(
		JSON.stringify(debug),
		/test-secret|private-|example\.test|Hello|hiddenScript/,
	);
	const item =
		type === "Search"
			? result.results?.[0]
			: type === "GetAllPages"
				? result[0]
				: result;
	return { result, item, debug, requests };
}

for (const type of Object.keys(configs)) {
	test(`${type} exposes formats with compatible defaults`, () => {
		const fields = find(type).fields;
		const format = fields.find((f) => f.key === "contentFormat");
		assert.equal(format.defaultValue, "legacy");
		assert.deepEqual(
			format.params.options.map((o) => o.value),
			["legacy", "metadata", "plainText", "markdown", "html"],
		);
		assert.equal(
			fields.find((f) => f.key === "includeContent").defaultValue,
			type !== "GetPage",
		);
		assert.equal(
			fields.find((f) => f.key === "maxCharacters").defaultValue,
			5000,
		);
		if (type !== "GetPage")
			assert.equal(fields.find((f) => f.key === "sortBy").defaultValue, "id");
	});
	test(`${type} explicit metadata overrides a saved Include Page Content toggle`, async (t) => {
		const { requests, item, debug } = await execute(t, type, {
			contentFormat: "metadata",
			includeContent: true,
			maxCharacters: -1,
		});
		assert.equal(debug.success, true);
		assert.equal(requests[0].has("expand"), false);
		assert.equal(requests[0].has("body-format"), false);
		assert.equal(item.title, "private-title");
		assert.doesNotMatch(JSON.stringify(item), /body|Body|Hello/);
	});
	test(`${type} HTML and the old toggle return the same storage markup`, async (t) => {
		const saved = await execute(t, type, { includeContent: true });
		const explicit = await execute(t, type, {
			contentFormat: "html",
			includeContent: false,
		});
		assert.equal(saved.debug.success, true);
		assert.deepEqual(saved.result, explicit.result);
		assert.equal(
			type === "Search"
				? explicit.item.body.storage.value
				: explicit.item.htmlBody,
			html,
		);
		if (type === "Search")
			assert.equal(explicit.item.body.storage.representation, "storage");
	});
	for (const [contentFormat, key, expected] of [
		["plainText", "textBody", "Review & edit\n\nHello team. See notes."],
		[
			"markdown",
			"markdownBody",
			"# Review & edit\n\nHello **team**. See [notes](https://example.test/a).",
		],
	]) {
		test(`${type} returns only ${contentFormat} after conversion`, async (t) => {
			const { item, requests, debug } = await execute(t, type, {
				contentFormat,
			});
			assert.equal(requests.length, 1);
			assert.equal(debug.success, true);
			assert.equal(debug.truncated, false);
			if (type === "GetPage")
				assert.equal(requests[0].get("body-format"), "storage");
			else assert.equal(requests[0].get("expand"), "body.storage");
			if (type === "Search")
				assert.deepEqual(item.body, { [contentFormat]: { value: expected } });
			else assert.equal(item[key], expected);
			assert.doesNotMatch(
				JSON.stringify(item),
				/private-view|hiddenScript|<strong>|htmlBody/,
			);
		});
	}
	test(`${type} counts Unicode after conversion`, async (t) => {
		const sample = page("<p>&amp;🌷a</p>");
		const { item, debug } = await execute(
			t,
			type,
			{ contentFormat: "plainText", maxCharacters: 2 },
			() => (type === "GetPage" ? sample : { results: [sample] }),
		);
		assert.equal(
			type === "Search" ? item.body.plainText.value : item.textBody,
			"&🌷",
		);
		assert.equal(item.contentTruncated, true);
		assert.equal(debug.truncated, true);
	});
	test(`${type} drops an oversized converted body while retaining metadata`, async (t) => {
		const sample = page(`<p>${"🌷".repeat(115000)}</p>`);
		const { item, debug } = await execute(
			t,
			type,
			{ contentFormat: "markdown", maxCharacters: 120000 },
			() => (type === "GetPage" ? sample : { results: [sample] }),
		);
		assert.equal(item.id, "11");
		assert.equal(item.markdownBody, undefined);
		assert.equal(item.body, undefined);
		assert.equal(item.contentTruncated, true);
		assert.equal(debug.truncated, true);
	});
}

for (const type of ["GetAllPages", "Search"]) {
	test(`${type} combines any label, spaces and a fixed sort order`, async (t) => {
		for (const [sortBy, order] of [
			[undefined, " order by id asc"],
			["id", " order by id asc"],
			["relevance", ""],
			["modified", " order by lastmodified desc"],
			["title", " order by title asc"],
		]) {
			const { requests, debug } = await execute(t, type, {
				sortBy,
				space: "HR,IT",
				spaceKeys: "HR, IT",
				labels: " Private-Label, été, private-label ",
			});
			assert.equal(debug.success, true);
			const text =
				type === "Search" ? ` and text~${JSON.stringify(query)}` : "";
			assert.equal(
				requests[0].get("cql"),
				'type=page and space in ("HR", "IT") and label in ("private-label", "été")' +
					text +
					order,
			);
		}
	});
	test(`${type} rejects unsafe filters and invalid choices before any request`, async (t) => {
		for (const config of [
			{ labels: 'private-label") or space="IT' },
			{ labels: "a\\b" },
			{ labels: ", , " },
			{ labels: "a".repeat(2049) },
			{ labels: ["private-label"] },
			{ sortBy: "id desc" },
			{ sortBy: "__proto__" },
			{ contentFormat: "raw" },
			{ contentFormat: "markdown", maxCharacters: 0 },
		]) {
			const { requests, debug, result } = await execute(t, type, config);
			assert.equal(requests.length, 0);
			assert.equal(debug.errorCategory, "configuration");
			assert.doesNotMatch(result, /private-label/);
		}
	});
}

test("Get All Pages keeps filters, ordering and content across continuations", async (t) => {
	const { requests, result } = await execute(
		t,
		"GetAllPages",
		{ labels: "private-label", sortBy: "modified", contentFormat: "plainText" },
		(n) => ({
			results: [page(`<p>Page ${n}</p>`, String(n))],
			_links: n === 1 ? { next: "?cursor=next&cql=discard&expand=extra" } : {},
		}),
	);
	assert.deepEqual(
		result.map((p) => p.textBody),
		["Page 1", "Page 2"],
	);
	for (const params of requests) {
		assert.equal(
			params.get("cql"),
			'type=page and space="HR" and label="private-label" order by lastmodified desc',
		);
		assert.equal(params.get("expand"), "body.storage");
	}
});

test("Search cannot return an alternate raw body if storage content is missing", async (t) => {
	const { result, item, debug } = await execute(
		t,
		"Search",
		{ contentFormat: "markdown" },
		() => ({
			results: [{ ...page(), body: { view: { value: "private-view" } } }],
		}),
	);
	assert.equal(item.body, undefined);
	assert.equal(item.contentTruncated, true);
	assert.equal(result.truncated, true);
	assert.equal(debug.truncated, true);
});

test("Confluence code and link text survive conversion along with task captions", async (t) => {
	const source = [
		'<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[if (x < 7 && y > 3) {}]]></ac:plain-text-body></ac:structured-macro>',
		'<p><ac:link><ri:page ri:content-title="TITLE"/><ac:plain-text-link-body><![CDATA[Link Text]]></ac:plain-text-link-body></ac:link></p>',
		"<ac:task-list><ac:task><ac:task-id>123</ac:task-id><ac:task-status>complete</ac:task-status><ac:task-body><span>Fix bug</span></ac:task-body></ac:task></ac:task-list>",
	].join("");
	for (const contentFormat of ["plainText", "markdown"]) {
		const { item, debug } = await execute(t, "GetPage", { contentFormat }, () =>
			page(source),
		);
		const value = item.textBody ?? item.markdownBody;
		assert.ok(value.includes("if (x < 7 && y > 3) {}"));
		assert.ok(value.includes("Link Text"));
		assert.ok(
			value.includes(
				contentFormat === "plainText" ? "Fix bug" : "- [x] Fix bug",
			),
		);
		assert.doesNotMatch(value, /ac:|CDATA|123|complete/);
		assert.equal(debug.truncated, false);
	}
});

test("A Markdown parser error keeps other results and never exposes the raw page or exception", async (t) => {
	const {
		ConfluenceDataParser,
	} = require("../build/knowledge-connectors/helper/confluenceParser");
	t.mock.method(
		ConfluenceDataParser.prototype,
		"toMarkdown",
		() => {
			throw new Error("private-exception");
		},
		{ times: 1 },
	);
	const { result, debug } = await execute(
		t,
		"Search",
		{ contentFormat: "markdown" },
		() => ({
			results: [page(), page("<p>Second page</p>", "12")],
		}),
	);
	assert.equal(result.size, 2);
	assert.equal(result.results[0].body, undefined);
	assert.equal(result.results[0].contentTruncated, true);
	assert.equal(result.results[1].body.markdown.value, "Second page");
	assert.doesNotMatch(
		JSON.stringify(result),
		/private-exception|private-view|Hello/,
	);
	assert.equal(debug.truncated, true);
});
