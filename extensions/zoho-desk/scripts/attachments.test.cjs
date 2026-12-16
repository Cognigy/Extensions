const assert = require("node:assert/strict");
const dns = require("node:dns");
const { test } = require("node:test");
const axios = require("axios");
const { downloadAgent } = require("../build/helpers/destinations");
const { decodeBase64File } = require("../build/helpers/attachments");
const { uploadTicketAttachmentNode } = require("../build/nodes/attachments/uploadTicketAttachment");

const provider = "https://files.example.test";
const second = "https://images.example.test:8443";
const limit = 20 * 1024 * 1024;
const connection = {
	clientId: "mock-id", clientSecret: "mock-secret", refreshToken: "mock-refresh",
	orgId: "123456789", dataCenter: "eu", allowedDownloadOrigins: provider + ",\n" + second
};
const file = {
	connection, inputKey: "result", storeLocation: "input", ticketId: "1234", fileName: "report.pdf",
	sourceType: "url", fileUrl: provider + "/report?signature=mock-signature", isPublic: "false"
};
const okFile = [200, Buffer.from("sample-pdf")];
const okAuth = [200, { access_token: "mock-access" }];
const okUpload = [200, { id: "file-1" }];
let sequence = 0;

// Each run supplies all expected responses. Unexpected requests never reach the network.
async function run(changes, replies = [], sink) {
	const previous = axios.defaults.adapter;
	const requests = [];
	const writes = [];
	axios.defaults.adapter = async request => {
		requests.push(request);
		const [status, data, headers = {}, onRequest] = replies[requests.length - 1] || [500, {}];
		if (onRequest) onRequest();
		if (data instanceof Error) throw data;
		return { status, data, headers, config: request };
	};
	try {
		// Isolate each fixture from the worker's connection-specific OAuth cache.
		const account = { ...(changes.connection || connection), refreshToken: "mock-refresh-" + (++sequence) };
		await uploadTicketAttachmentNode.function({
			config: { ...file, ...changes, connection: account },
			cognigy: { input: {}, context: {}, api: { addToInput: sink || ((_, value) => writes.push(value)) } }
		});
		assert.equal(writes.length, 1);
		return { requests, value: writes[0] };
	} finally {
		axios.defaults.adapter = previous;
		assert.equal(requests.length, replies.length);
	}
}

test("disabled, unapproved and malformed file destinations stop before any network request", async () => {
	for (const allowedDownloadOrigins of [undefined, "", "-", "*", provider + "/files"]) {
		const { value } = await run({ connection: { ...connection, allowedDownloadOrigins } });
		assert.ok(value.error);
	}
	for (const fileUrl of [
		"http://files.example.test/report", provider + ".other.test/file", provider + ":9443/report",
		"https://user@files.example.test/file", provider + "/file#fragment"
	]) {
		const { value } = await run({ fileUrl });
		assert.ok(value.error);
	}
	for (const address of ["127.0.0.1", "localhost", "[::1]", "192.168.0.1"]) {
		const origin = "https://" + address;
		const { value } = await run({ fileUrl: origin + "/x", connection: { ...connection, allowedDownloadOrigins: origin } });
		assert.ok(value.error);
	}
});

test("the socket accepts only public DNS answers, rejecting empty and mixed address sets", async () => {
	const previous = dns.lookup;
	const resolve = (answers, all = true) => new Promise((accept, reject) => {
		dns.lookup = (_host, options, done) => {
			assert.equal(options.all, true);
			done(null, answers);
		};
		downloadAgent.options.lookup("files.example.test", { all }, (err, address, family) =>
			err ? reject(err) : accept([address, family]));
	});
	try {
		const v4 = { address: "93.184.216.34", family: 4 };
		const v6 = { address: "2606:4700:4700::1111", family: 6 };
		assert.deepEqual(await resolve([v4], false), [v4.address, 4]);
		assert.deepEqual(await resolve([v4, v6]), [[v4, v6], undefined]);
		await assert.rejects(resolve([]), /public addresses/);
		for (const address of ["127.0.0.1", "10.1.1.1", "169.254.1.1", "100.64.1.1", "224.1.1.1", "::1",
			"::ffff:127.0.0.1", "fe80::1", "fc00::1", "2001:db8::1", "2002::1"]) {
			await assert.rejects(resolve([v4, { address, family: address.includes(":") ? 6 : 4 }], false), /public addresses/);
		}
	} finally {
		dns.lookup = previous;
	}
});

test("unsafe file metadata, header overrides and cross-origin credentials never dispatch", async () => {
	for (const changes of [
		{ ticketId: ".." }, { fileName: "bad\r\nfile" }, { mimeType: "application/pdf\nbad" },
		{ sourceType: "unknown" }, { isPublic: "unknown" },
		{ fileUrlHeaders: { Authorization: "Bearer mock" } },
		{ fileUrlHeaders: { Authorization: "Bearer mock" }, fileUrlHeadersOrigin: second },
		{ fileUrlHeaders: { Authorization: "Bearer mock", authorization: "second" }, fileUrlHeadersOrigin: provider },
		{ fileUrlHeaders: { Host: "other.example.test" }, fileUrlHeadersOrigin: provider },
		{ fileUrlHeaders: { "X-Test": "invalid\nvalue" }, fileUrlHeadersOrigin: provider }
	]) {
		const { value } = await run(changes);
		assert.ok(value.error);
	}
});

test("only origin-bound headers reach the provider, only Zoho credentials reach the ticket API", async () => {
	const defaults = axios.defaults.headers.get;
	axios.defaults.headers.get = { Authorization: "Bearer inherited", Cookie: "mock-cookie", "X-Api-Key": "private" };
	try {
		for (const custom of [true, false]) {
			const { value, requests: [download, auth, upload] } = await run({
				fileUrl: second + "/file", fileUrlHeadersOrigin: second,
				fileUrlHeaders: custom ? { Authorization: "Bearer provider", "X-File": "mock" } : {}
			}, [okFile, okAuth, okUpload]);
			assert.deepEqual(value, { id: "file-1" });
			assert.equal(download.headers.get("Authorization"), custom ? "Bearer provider" : undefined);
			assert.equal(download.headers.get("X-File"), custom ? "mock" : undefined);
			for (const key of ["Cookie", "X-Api-Key", "orgId"]) assert.equal(download.headers.has(key), false);
			assert.equal(download.httpsAgent, downloadAgent);
			assert.equal(download.maxRedirects, 0);
			assert.equal(download.proxy, false);
			assert.equal(download.maxContentLength, limit);
			assert.ok(download.signal && download.timeout > 0 && download.timeout <= 8000);
			assert.equal(auth.url, "https://accounts.zoho.eu/oauth/v2/token");
			assert.equal(upload.url, "https://desk.zoho.eu/api/v1/tickets/1234/attachments");
			assert.equal(upload.params.isPublic, false);
			assert.equal(upload.headers.get("Authorization"), "Zoho-oauthtoken mock-access");
			assert.equal(upload.headers.has("X-File"), false);
			assert.match(upload.data.getBuffer().toString(), /sample-pdf/);
		}
	} finally {
		axios.defaults.headers.get = defaults;
	}
});

test("failed, partial, HTML and oversized downloads stop before OAuth without leaking diagnostic data", async () => {
	const failure = Object.assign(new Error("mock-signature"), { response: { data: { message: "mock-cookie" } } });
	for (const reply of [
		[302, Buffer.from("redirect")], [206, Buffer.from("partial")], [200, Buffer.alloc(0)],
		[200, Buffer.from("<html>sign in</html>"), { "content-type": "text/html" }],
		[200, Buffer.alloc(limit + 1)], [500, failure]
	]) {
		const { value } = await run({}, [reply]);
		assert.ok(value.error);
		assert.doesNotMatch(JSON.stringify(value), /mock-signature|mock-cookie/);
	}
	const { value } = await run({}, [[200, Buffer.alloc(limit)], okAuth, okUpload]);
	assert.equal(value.id, "file-1");
	const limited = await run({}, [[429, { message: "mock-secret" }, { "retry-after": "45" }]]);
	assert.equal(limited.value.error.status, 429);
	assert.equal(limited.value.error.retryAfterSeconds, 45);
	assert.doesNotMatch(JSON.stringify(limited.value), /mock-secret/);
});

test("Base64 is validated before allocation and needs no URL permissions", async () => {
	const encoded = 4 * Math.ceil(limit / 3);
	assert.equal(decodeBase64File("A".repeat(encoded - 1) + "=").length, limit);
	assert.throws(() => decodeBase64File("A".repeat(encoded)), /20 MiB/);
	assert.throws(() => decodeBase64File(" ".repeat(encoded + 1024 * 1024) + "YQ=="), /raw input/);
	for (const text of ["YR==", "YWJ=", "====", "a=00", "  "]) {
		assert.throws(() => decodeBase64File(text), /valid base64/);
	}
	const { value } = await run({
		sourceType: "base64", base64Content: "data:text/plain;base64,YQ==\r\n",
		connection: { ...connection, allowedDownloadOrigins: "" }
	}, [okAuth, okUpload]);
	assert.equal(value.id, "file-1");
});

test("expired downloads and invalid storage prevent dispatch, successful writes never retry on storage errors", async () => {
	const original = Date.now;
	let ms = original();
	Date.now = () => ms;
	try {
		const { value } = await run({}, [[...okFile, {}, () => { ms += 18001; }]]);
		assert.ok(value.error);
	} finally {
		Date.now = original;
	}
	await assert.rejects(run({ inputKey: "result..file" }), /storage path/i);
	let count = 0;
	await assert.rejects(run({}, [okFile, okAuth, okUpload], () => {
		count += 1;
		throw new Error("storage rejected");
	}), /write succeeded but storage failed/i);
	assert.equal(count, 1);
	const { value } = await run({}, [okFile, okAuth, [200, { id: "file-1", data: "x".repeat(65000) }]]);
	assert.deepEqual(value, { compact: true, success: true, id: "file-1" });
});

test("a missing attachment receipt never becomes a successful write", async () => {
	for (const reply of [[204, ""], [200, {}], [200, { message: "x".repeat(65000) }]]) {
		const { value } = await run({}, [okFile, okAuth, reply]);
		assert.ok(value.error);
		assert.equal(value.unconfirmed, true);
		assert.equal(value.success, undefined);
	}
});

test("parallel uploads keep file contents, provider headers and Zoho sessions separate", async () => {
	const previous = axios.defaults.adapter;
	const requests = [];
	const users = Array.from({ length: 16 }, (_, i) => String(1000 + i));
	axios.defaults.adapter = async request => {
		requests.push(request);
		await new Promise(resolve => setImmediate(resolve));
		const url = new URL(request.url);
		let data;
		if (url.origin === provider) {
			data = Buffer.from("file-" + url.pathname.slice(1));
		} else if (url.pathname === "/oauth/v2/token") {
			data = { access_token: "mock-access-" + new URLSearchParams(request.data).get("refresh_token") };
		} else {
			data = { id: url.pathname.split("/").at(-2) };
		}
		return { status: 200, data, config: request, headers: {} };
	};
	try {
		const writes = await Promise.all(users.map(async id => {
			const input = {};
			await uploadTicketAttachmentNode.function({
				config: {
					...file, ticketId: id, fileUrl: provider + "/" + id, fileUrlHeadersOrigin: provider,
					fileUrlHeaders: { Authorization: "Bearer mock-file-" + id },
					connection: { ...connection, orgId: id, refreshToken: "mock-parallel-" + id }
				},
				cognigy: { input, api: { addToInput: (key, value) => { input[key] = value; } } }
			});
			return input.result;
		}));
		assert.deepEqual(writes, users.map(id => ({ id })));
		assert.equal(requests.length, users.length * 3);
		for (const id of users) {
			const download = requests.find(request => request.url === provider + "/" + id);
			const upload = requests.find(request => request.url.endsWith("/tickets/" + id + "/attachments"));
			assert.equal(download.headers.get("Authorization"), "Bearer mock-file-" + id);
			assert.equal(upload.headers.get("orgId"), id);
			assert.equal(upload.headers.get("Authorization"), "Zoho-oauthtoken mock-access-mock-parallel-" + id);
			assert.ok(upload.data.getBuffer().toString().includes("file-" + id));
		}
	} finally {
		axios.defaults.adapter = previous;
	}
});
