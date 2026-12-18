const assert = require("node:assert/strict");
const test = require("node:test");
const axios = require("axios");
const extension = require("../build/module.js").default;
const { validateStorage, storeResult } = require("../build/helpers/storage.js");

const connection = {
	clientId: "local", clientSecret: "fixture", refreshToken: "offline", dataCenter: "eu", orgId: "123"
};
const config = {
	connection, storeLocation: "input", inputKey: "test.result", contextKey: "test.context",
	ticketId: "123", subject: "Example", departmentId: "567", contactId: "890",
	ticket: { subject: "Updated" }, content: "Comment", isPublic: "false",
	fromEmailAddress: "desk@example.invalid", to: "customer@example.invalid", message: "Sample"
};
const fake = (t, respond) => {
	const requests = [];
	const writes = [];
	const routes = [];
	const cognigy = {
		input: {}, context: {},
		api: {
			addToInput: (...args) => writes.push(args),
			addToContext: (...args) => writes.push(args),
			setNextNode: id => routes.push(id)
		}
	};
	const old = axios.defaults.adapter;
	t.after(() => { axios.defaults.adapter = old; });
	axios.defaults.adapter = async request => {
		const token = request.url.endsWith("/oauth/v2/token");
		if (!token) requests.push(request);
		const response = token ? { data: { access_token: "offline", expires_in: 3600 } } : await respond(request);
		return { config: request, status: 200, headers: {}, ...response };
	};
	const run = async (type, options = {}) => {
		const node = extension.nodes.find(n => n.type === type);
		const childConfigs = (node.dependencies?.children || []).map(type => ({ id: type, type }));
		await node.function({ cognigy, childConfigs, config: { ...config, ...options } });
		return writes.at(-1)?.[1];
	};
	return { run, cognigy, requests, writes, routes };
};

test("all workflow nodes preflight their selected storage location", async t => {
	const { run, cognigy, requests, writes } = fake(t, () => ({ data: { id: "123" } }));
	const parents = extension.nodes.filter(node => !node.parentType);
	assert.equal(parents.length, 28);
	for (const { type } of parents) {
		await assert.rejects(run(type, { inputKey: "invalid..path" }), /storage path/);
	}
	for (const inputKey of ["test.constructor.child", "test.__proto__.child", " prototype ", "x[0]", "", "a.".repeat(33) + "b"]) {
		assert.throws(() => validateStorage(cognigy, { ...config, inputKey }), /storage path/);
	}
	cognigy.context.test = false;
	await assert.rejects(run("createTicket", { storeLocation: "context" }), /conflicts/);
	assert.equal(requests.length, 0);
	assert.equal(writes.length, 0);
});

test("context uses its own key and does not overwrite input or inherited objects", async t => {
	const { run, cognigy, writes } = fake(t, () => ({ data: { id: "123" } }));
	const inherited = { test: {} };
	cognigy.context = Object.create(inherited);
	await run("getTicket", { storeLocation: "context" });
	assert.deepEqual(writes, [["test.context", { id: "123" }, "simple"]]);
	assert.deepEqual(cognigy.context.test.context, { id: "123" });
	assert.deepEqual(inherited.test, {});
	assert.deepEqual(cognigy.input, {});
});

test("creation, update, private comment and email use the expected payload and one write each", async t => {
	const { run, requests, writes } = fake(t, () => ({ data: { id: "123" } }));
	await run("createTicket");
	await run("updateTicket", { disableClosureNotification: "false" });
	await run("addTicketComment");
	await run("replyToTicket", { sendImmediately: "false", isForward: "false" });
	assert.deepEqual(requests.map(r => [r.method, new URL(r.url).pathname]), [
		["post", "/api/v1/tickets"], ["patch", "/api/v1/tickets/123"],
		["post", "/api/v1/tickets/123/comments"], ["post", "/api/v1/tickets/123/sendReply"]
	]);
	assert.equal(writes.length, 4);
	assert.equal(JSON.parse(requests[0].data).contactId, "890");
	assert.equal(requests[1].params.disableClosureNotification, false);
	assert.equal(JSON.parse(requests[2].data).isPublic, false);
	assert.equal(JSON.parse(requests[3].data).sendImmediately, false);
	assert.equal(JSON.parse(requests[3].data).isForward, false);
});

test("invalid notification settings stop before any API operation", async t => {
	const { run, requests } = fake(t, () => ({ data: { id: "123" } }));
	for (const field of ["sendImmediately", "isForward", "disableClosureNotification"]) {
		const value = await run(field === "disableClosureNotification" ? "updateTicket" : "replyToTicket", { [field]: "maybe" });
		assert.match(value.error.message, /Boolean/);
	}
	assert.equal(requests.length, 0);
});

test("404, empty and malformed payloads choose distinct child branches", async t => {
	const responses = [{ status: 404 }, { status: 204 }, { data: { data: [] } }, { data: { data: [{ id: "123" }] } }];
	const { run, routes } = fake(t, () => responses.shift() || { data: { message: "synthetic" } });
	for (const type of ["getTicket", "filterTickets", "filterTickets", "filterTickets", "getTicket", "filterTickets"]) {
		await run(type);
	}
	assert.deepEqual(routes, ["onNotFoundTicket", "onNotFoundTicketsByFilter", "onNotFoundTicketsByFilter",
		"onFoundTicketByFilter", "onErrorTicket", "onErrorTicketsByFilter"]);
	assert.ok((await run("listTicketComments")).error);
	assert.equal((await run("createTicket")).unconfirmed, true);
});

test("oversized reads fail safely and large writes return a compact receipt", async t => {
	const { run, routes } = fake(t, () => ({ data: { id: "123", description: "é".repeat(32000) } }));
	assert.equal((await run("getTicket")).error.errorCode, "RESULT_TOO_LARGE");
	assert.equal(routes[0], "onErrorTicket");
	assert.deepEqual(await run("createTicket"), { compact: true, success: true, id: "123" });
});

test("partial HTTP results cannot confirm a write or choose a successful lookup branch", async t => {
	const { run, routes, requests } = fake(t, () => ({ status: 206, data: { id: "123", data: [] } }));
	for (const type of ["getTicket", "filterTickets", "listTicketComments"]) {
		assert.ok((await run(type)).error);
	}
	assert.deepEqual(routes, ["onErrorTicket", "onErrorTicketsByFilter"]);
	assert.equal((await run("updateTicket")).unconfirmed, true);
	assert.equal(requests.length, 4);
});

test("incomplete or empty pages with continuation are not conclusive ticket searches", async t => {
	let response;
	const { run, routes } = fake(t, () => ({ data: response }));
	for (const flag of [{ incomplete: true }, { complete: false }, { hasMore: true }, { hasMoreRecords: "true" }]) {
		response = { data: [], ...flag };
		assert.ok((await run("filterTickets")).error);
		assert.equal(routes.at(-1), "onErrorTicketsByFilter");
	}
	response = { data: [{ id: "123" }], hasMore: true };
	assert.deepEqual(await run("filterTickets"), response);
	assert.equal(routes.at(-1), "onFoundTicketByFilter");
});

test("ticket updates check their target and replies and comments require a receipt", async t => {
	let response;
	const { run, requests } = fake(t, () => ({ data: response }));
	for (response of [{ id: "456" }, { id: "456", description: "x".repeat(62000) }, {}]) {
		assert.equal((await run("updateTicket")).unconfirmed, true);
	}
	for (const type of ["addTicketComment", "replyToTicket"]) {
		response = {};
		assert.equal((await run(type)).unconfirmed, true);
		response = { id: "456" };
		assert.deepEqual(await run(type), response);
	}
	response = { ticketNumber: "555" };
	assert.deepEqual(await run("updateTicket"), response);
	assert.equal(requests.length, 8);
});

test("a compact receipt requires a usable ID or ticket number", async t => {
	let response;
	const { run } = fake(t, () => ({ data: { description: "x".repeat(62000), ...response } }));
	for (const id of ["", "  ", 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "x".repeat(257)]) {
		response = { id, ticketNumber: " " };
		const receipt = await run("updateTicket");
		assert.equal(receipt.unconfirmed, true);
		assert.equal(receipt.success, undefined);
	}
	response = { id: " ", ticketNumber: " 321 " };
	assert.deepEqual(await run("updateTicket"), { compact: true, success: true, ticketNumber: "321" });
});

test("storage failure following a write never triggers another write or leaks the SDK message", async t => {
	const { run, requests, cognigy } = fake(t, () => ({ data: { id: "123" } }));
	let attempts = 0;
	cognigy.api.addToInput = () => { attempts++; throw Error("unsafe"); };
	await assert.rejects(run("createTicket"), /write succeeded but storage failed/);
	assert.equal(requests.length, 1);
	assert.equal(attempts, 1);
	assert.throws(() => storeResult(cognigy, config, {}), /Could not store Zoho Desk result/);
	assert.deepEqual(cognigy.input, {});
});

test("comments remain bounded at 5,000 across different page sizes and reject repeated pages", async t => {
	let total = 5000;
	let repeat = false;
	const { run } = fake(t, request => {
		const { from, limit } = request.params;
		const data = Array.from({ length: Math.min(total - from, limit) }, (_, i) => ({ id: String((repeat ? 0 : from) + i) }));
		return { data: { data } };
	});
	for (const pageSize of [100, 99]) {
		const value = await run("listTicketComments", { pageSize, commentLimit: 1 });
		assert.equal(value.data.length, 1);
	}
	total++;
	assert.match((await run("listTicketComments", { pageSize: 99 })).error.message, /Too many comments/);
	repeat = true;
	assert.match((await run("listTicketComments")).error.message, /Invalid Zoho Desk comment page/);
});

test("2xx error responses never become write receipts or expose provider details", async t => {
	let response;
	const { run, requests, writes } = fake(t, () => ({ data: response }));
	for (const type of ["updateTicket", "replyToTicket", "addTicketComment", "createTicket"]) {
		for (const flag of [{ error: "private" }, { errors: ["private"] }, { errorMessage: "private" },
			{ success: false }, { isError: true }, { errorCode: "INVALID_DATA" },
			{ id: undefined, status: "error" }, { success: "false" }]) {
			for (const size of [62000, 0]) {
				response = { id: "123", message: "private", details: "x".repeat(size), ...flag };
				const before = requests.length;
				const result = await run(type);
				assert.equal(requests.length, before + 1);
				assert.equal(writes.length, before + 1);
				assert.equal(result.success, undefined);
				assert.equal(result.unconfirmed, true);
				assert.ok(result.error.message);
				assert.doesNotMatch(JSON.stringify(result), /private/);
			}
		}
	}
});

test("shared read nodes reject explicit errors in envelopes and rows without leaking provider details", async t => {
	let response;
	const { run } = fake(t, () => ({ data: response }));
	for (const type of ["listTicketConversations", "listTicketThreads", "listTicketComments"]) {
		for (response of [{ data: [], error: "private" }, { data: [{ id: "1", success: false, message: "private" }] },
			[{ id: "1", errors: ["private"] }]]) {
			const result = await run(type);
			assert.ok(result.error?.message);
			assert.doesNotMatch(JSON.stringify(result), /private/);
		}
	}
});

test("valid Desk responses preserve custom statuses, nested fields, empty diagnostics and no content", async t => {
	const record = { id: "123", status: "Failed", errors: [], error: null, success: true, cf: { error: "custom" } };
	const replies = [{ data: record }, { data: { data: [record] } }, { status: 204 }];
	const { run, routes } = fake(t, () => replies.shift());
	assert.deepEqual(await run("getTicket"), record);
	assert.deepEqual(routes, ["onFoundTicket"]);
	assert.deepEqual(await run("listTicketConversations"), { data: [record] });
	assert.equal(await run("updateTicket"), null);
});

test("Get Ticket only routes the requested record to On Found", async t => {
	const { run, routes, writes } = fake(t, () => ({ data: { id: "456", subject: "private" } }));
	const result = await run("getTicket", { ticketId: "123" });
	assert.deepEqual(routes, ["onErrorTicket"]);
	assert.ok(result.error?.message);
	assert.doesNotMatch(JSON.stringify(writes), /private|456/);
});

test("short comment pages honor continuation before applying newest-first selection", async t => {
	const old = { id: "old", createdTime: "2026-01-01" };
	const latest = { id: "latest", createdTime: "2026-02-01" };
	const { run, requests } = fake(t, ({ params }) => ({ data: params.from === 0 ?
		{ data: [old], hasMore: true } :
		{ data: [latest, { id: "other", createdTime: "2025-01-01" }], hasMoreRecords: false, truncated: "false" } }));
	const result = await run("listTicketComments", { pageSize: 2, commentLimit: 1 });
	assert.deepEqual(requests.map(r => r.params.from), [0, 1]);
	assert.deepEqual(result, { data: [latest], hasMoreRecords: false, truncated: "false" });
});

test("ambiguous comment pages cannot loop or report a partial result as complete", async t => {
	let response;
	const { run, requests } = fake(t, () => ({ data: response }));
	for (response of [{ data: [], hasMore: true }, { data: [{ id: "1" }], hasMore: true, hasMoreRecords: false },
		{ data: [{ id: "1" }], hasMore: "unknown" }, { data: [{ id: "1" }], nextPage: "opaque" },
		{ data: [{ id: "1" }], truncated: true }]) {
		const before = requests.length;
		const result = await run("listTicketComments");
		assert.ok(result.error?.message);
		assert.equal(requests.length, before + 1);
	}
});

test("a promised comment page must advance, and an explicit continuation cannot exceed 5000", async t => {
	let missing = true;
	const { run, requests } = fake(t, ({ params: { from, limit } }) => {
		if (missing) {
			return from ? { status: 204 } : { data: { data: [{ id: "1" }], hasMoreRecords: true } };
		}
		const data = Array.from({ length: limit }, (_, i) => ({ id: String(from + i) }));
		return { data: { data, hasMore: true } };
	});
	assert.ok((await run("listTicketComments")).error);
	assert.equal(requests.length, 2);
	missing = false;
	assert.match((await run("listTicketComments", { commentLimit: 1 })).error.message, /Too many comments/);
	assert.equal(requests.length, 52);
});
