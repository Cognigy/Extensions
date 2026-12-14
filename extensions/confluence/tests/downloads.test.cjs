const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Client } = require("../build/client");
const {
	downloadPdf,
	listPdfs,
	MAX_PDF_BYTES,
} = require("../build/knowledge-connectors/helper/attachments");

const gateway =
	"https://api.atlassian.com/ex/confluence/11111111-2222-4333-8444-555555555555";
const client = new Client({
	domain: gateway,
	email: "mock@example.test",
	key: "dummy-secret",
});
const pdf = { id: "att91", title: "Manual.PDF" };
const bytes = new TextEncoder().encode(" \n\t%PDF-1.7\n");

test("attachment paging keeps the gateway, counts all files and returns only PDF metadata", async (t) => {
	const requests = [];
	t.mock.method(globalThis, "fetch", async (url) => {
		requests.push(url);
		if (requests.length === 1)
			return Response.json(
				{
					results: [
						{ id: "att90", title: "Notes.pdf.docx" },
						{
							...pdf,
							status: "current",
							pageId: "42",
							mediaType: "application/octet-stream",
							fileSize: bytes.length,
							version: { number: 2, message: "private" },
							downloadLink: "https://other.invalid/file?secret=signed",
							_links: { download: "/private" },
						},
					],
					total: 4,
				},
				{
					headers: {
						Link: '<https://other.invalid/?cursor=a%2Bb>; rel="next"',
					},
				},
			);
		if (requests.length === 2)
			return Response.json({
				results: [pdf, { id: "92", title: "logo.png" }],
				_links: { next: "?cursor=next" },
			});
		return Response.json({
			results: [
				{
					id: "93",
					title: "Report",
					mediaType: "Application/PDF; charset=utf-8",
				},
			],
		});
	});
	assert.deepEqual(await listPdfs(client, "42"), [
		{ ...pdf, fileSize: bytes.length, version: { number: 2 } },
		{ id: "93", title: "Report" },
	]);
	const endpoint = `${gateway}/wiki/api/v2/pages/42/attachments?status=current&limit=250`;
	assert.deepEqual(requests, [
		endpoint,
		`${endpoint}&cursor=a%2Bb`,
		`${endpoint}&cursor=next`,
	]);
});

test("incomplete attachment pagination cannot be mistaken for an empty PDF list", async (t) => {
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({
			results: [{ id: "att1", title: "image.jpg" }],
			hasMore: true,
		}),
	);
	await assert.rejects(listPdfs(client, "42"), { category: "pagination" });
});

test("invalid page and attachment identifiers fail before any request", async (t) => {
	const request = t.mock.fn();
	const stub = { get: request, download: request };
	for (const id of [null, 42, "", "..", "42/other", "42?token=private"]) {
		await assert.rejects(listPdfs(stub, id), { category: "invalid_response" });
		await assert.rejects(downloadPdf(stub, id, pdf), {
			category: "invalid_response",
		});
		await assert.rejects(downloadPdf(stub, "42", { ...pdf, id }), {
			category: "invalid_response",
		});
	}
	assert.equal(request.mock.callCount(), 0);
});

test("attachment metadata must belong to this page and describe a valid file", async (t) => {
	let record;
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({ results: [{ ...pdf, ...record }] }),
	);
	for (record of [
		{ id: "attatt91" },
		{ pageId: "41" },
		{ pageId: 42 },
		{ status: "trashed" },
		{ title: " " },
		{ title: "../private.pdf" },
		{ title: "private\nfile.pdf" },
		{ mediaType: 1 },
		{ fileSize: -1 },
		{ fileSize: 1.5 },
		{ version: {} },
		{ version: { number: 0 } },
		{ version: { number: "2&secret=private" } },
	]) {
		await assert.rejects(listPdfs(client, "42"), (error) => {
			assert.equal(error.category, "invalid_response");
			assert.doesNotMatch(error.message, /secret|private/);
			return true;
		});
	}
});

test("download builds the versioned API path from IDs only and limits the response", async (t) => {
	const download = t.mock.fn(async () => bytes);
	const file = {
		...pdf,
		version: { number: 3 },
		fileSize: bytes.length,
		downloadLink: "https://other.invalid/?token=private",
	};
	assert.equal(await downloadPdf({ download }, "42", file), bytes);
	assert.equal(
		await downloadPdf({ download }, "42", { ...pdf, id: "92" }),
		bytes,
	);
	assert.equal(MAX_PDF_BYTES, 10 * 1024 * 1024);
	assert.deepEqual(
		download.mock.calls.map((call) => call.arguments),
		[
			[
				"/wiki/rest/api/content/42/child/attachment/att91/download?version=3",
				MAX_PDF_BYTES,
			],
			[
				"/wiki/rest/api/content/42/child/attachment/att92/download",
				MAX_PDF_BYTES,
			],
		],
	);
});

test("an oversized attachment fails individually while other PDFs remain available", async (t) => {
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({
			results: [
				{ ...pdf, fileSize: MAX_PDF_BYTES + 1 },
				{ ...pdf, id: "att92" },
			],
		}),
	);
	const [large, small] = await listPdfs(client, "42");
	const download = t.mock.fn(async () => bytes);
	await assert.rejects(downloadPdf({ download }, "42", large), {
		category: "size",
	});
	assert.equal(download.mock.callCount(), 0);
	assert.equal(await downloadPdf({ download }, "42", small), bytes);
});

test("download rejects truncated data and files masquerading as PDFs", async () => {
	await assert.rejects(
		downloadPdf({ download: async () => bytes }, "42", {
			...pdf,
			fileSize: bytes.length + 1,
		}),
		/listed size/,
	);
	for (const body of [
		"",
		"<html>private %PDF-1.7",
		"%PDF-invalid",
		`${" ".repeat(1024)}%PDF-1.7`,
	]) {
		await assert.rejects(
			downloadPdf({ download: async () => Buffer.from(body) }, "42", pdf),
			/Missing PDF header/,
		);
	}
});
