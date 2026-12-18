const assert = require("node:assert/strict");
const test = require("node:test");
const axios = require("axios");
const extension = require("../build/module.js").default;

const tokenUrl = "https://accounts.zoho.eu/oauth/v2/token";
const deskUrl = "https://desk.zoho.eu/api/v1";
const page = { from: 0, limit: 25 };
const ticket = { ticketId: "123" };
const department = { departmentId: "456" };
const contact = { contactId: "789" };

// Keep expected URLs, query types and JSON bodies independent of the node builders.
const cases = [
	{
		type: "listTicketAttachments", method: "get", path: "/tickets/123/attachments", key: "attachments",
		fields: { ...ticket, from: "4", limit: "10", sortBy: "-createdTime", isPublic: "false", include: "creator" },
		params: { from: 4, limit: 10, sortBy: "-createdTime", isPublic: false, include: "creator" }
	},
	{
		type: "getContact", method: "get", path: "/contacts/789", key: "contact",
		fields: { ...contact, include: "owner", rawQueryParams: '{"include":"accounts","extra":"kept"}' },
		params: { include: "owner", extra: "kept" }
	},
	{
		type: "listContacts", method: "get", path: "/contacts", key: "contacts",
		fields: { include: "accounts", viewId: "31", sortBy: "-createdTime", fields: "firstName,lastName" },
		params: { ...page, include: "accounts", viewId: "31", sortBy: "-createdTime", fields: "firstName,lastName" }
	},
	{
		type: "createContact", method: "post", path: "/contacts", key: "contact",
		fields: { firstName: "Ada", lastName: " Example ", additionalContactFields: '{"lastName":"old","cf":{"code":"X"}}' },
		body: { firstName: "Ada", lastName: "Example", cf: { code: "X" } }
	},
	{
		type: "updateContact", method: "patch", path: "/contacts/789", key: "contact",
		fields: { ...contact, email: "example@example.invalid", city: " ", contactData: { cf: { approved: false } } },
		body: { email: "example@example.invalid", cf: { approved: false } }
	},
	{
		type: "listTicketsByContact", method: "get", path: "/contacts/789/tickets", key: "contactTickets",
		fields: { ...contact, ...department, sortBy: "dueDate", dueDate: "today", isSpam: "false", include: "assignee" },
		params: { ...page, ...department, sortBy: "dueDate", dueDate: "today", isSpam: false, include: "assignee" }
	},
	{
		type: "listDepartments", method: "get", path: "/departments", key: "departments",
		fields: { searchStr: " Support ", isEnabled: "false", chatStatus: "online", limit: "200" },
		params: { searchStr: "Support", isEnabled: false, chatStatus: "online", from: 0, limit: 200 }
	},
	{
		type: "listAgents", method: "get", path: "/agents", key: "agents",
		fields: {
			searchStr: "Ada", status: "ACTIVE", departmentIds: "456,457", profileIds: "91", roleIds: "92",
			include: "profile", sortOrder: "asc", isConfirmed: "true", isLightAgent: "false", from: "5"
		},
		params: {
			searchStr: "Ada", status: "ACTIVE", departmentIds: "456,457", profileIds: "91", roleIds: "92",
			include: "profile", sortOrder: "asc", isConfirmed: true, isLightAgent: false, from: 5, limit: 25
		}
	},
	{
		type: "listMailReplyAddresses", method: "get", path: "/mailReplyAddress", key: "mailReplyAddresses",
		fields: { ...department, isActive: "true", from: "7", limit: "9" },
		params: { ...department, isActive: true, from: 7, limit: 9 }
	},
	{
		type: "getTicketResolution", method: "get", path: "/tickets/123/resolution", key: "resolution",
		fields: ticket
	},
	{
		type: "getResolutionHistory", method: "get", path: "/tickets/123/resolutionHistory", key: "resolutionHistory",
		fields: { ...ticket, from: "8", rawQueryParams: { from: 99, extra: "kept" } },
		params: { from: 8, limit: 25, extra: "kept" }
	},
	{
		type: "updateTicketResolution", method: "patch", path: "/tickets/123/resolution", key: "resolution",
		fields: { ...ticket, content: " Resolved ", isNotifyContact: "false" },
		body: { content: "Resolved", isNotifyContact: false }
	},
	{
		type: "searchTags", method: "get", path: "/tags/search", key: "tags",
		fields: { ...department, searchVal: " test ", limit: "7" },
		params: { ...department, searchVal: "test", from: 0, limit: 7 }
	},
	{
		type: "listTicketTags", method: "get", path: "/ticketTags", key: "tags",
		fields: { ...department, sortBy: "count" },
		params: { ...page, ...department, sortBy: "count" }
	},
	{
		type: "listTagsInTicket", method: "get", path: "/tickets/123/tags", key: "ticketTags",
		fields: ticket
	},
	{
		type: "addTagToTicket", method: "post", path: "/tickets/123/associateTag", key: "ticketTags",
		fields: { ...ticket, tags: '[" alpha ","beta"]' },
		body: { tags: ["alpha", "beta"] }
	},
	{
		type: "removeTagFromTicket", method: "post", path: "/tickets/123/dissociateTag", key: "ticketTags",
		fields: { ...ticket, tags: ["beta"] },
		body: { tags: ["beta"] }
	},
	{
		type: "replaceTicketTags", method: "patch", path: "/tags/71/replace", key: "ticketTags",
		fields: { tagId: "71", replacementTagId: "72" },
		body: { id: "72" }
	},
	{
		type: "listTicketThreads", method: "get", path: "/tickets/123/threads", key: "threads",
		fields: { ...ticket, sortBy: "-createdTime", from: "1", limit: "40" },
		params: { sortBy: "-createdTime", from: 1, limit: 40 }
	},
	{
		type: "listTicketConversations", method: "get", path: "/tickets/123/conversations", key: "conversations",
		fields: { ...ticket, rawQueryParams: { include: "author" } },
		params: { ...page, include: "author" }
	},
	{
		type: "addTicketComment", method: "post", path: "/tickets/123/comments", key: "comment",
		fields: { ...ticket, content: " Internal ", contentType: "plainText", isPublic: "false", attachmentIds: '[" 88 "]' },
		body: { content: "Internal", contentType: "plainText", isPublic: false, attachmentIds: ["88"] }
	}
];

let fixture = 0;
async function run(type, fields, response, storeLocation = "input") {
	const node = extension.nodes.find(candidate => candidate.type === type);
	assert.ok(node, type);
	const defaults = Object.fromEntries(node.fields.map(field => [field.key, field.defaultValue]));
	const connection = {
		clientId: "fixture", clientSecret: "fixture", refreshToken: "offline-" + ++fixture,
		dataCenter: "eu", orgId: "111"
	};
	const config = { ...defaults, ...fields, connection, storeLocation };
	const calls = [];
	const writes = [];
	const cognigy = {
		input: {}, context: {},
		api: {
			addToInput: (...args) => writes.push(["input", ...args]),
			addToContext: (...args) => writes.push(["context", ...args])
		}
	};
	const previous = axios.defaults.adapter;
	axios.defaults.adapter = async request => {
		calls.push(request);
		const reply = request.url === tokenUrl ? { data: { access_token: "offline", expires_in: 3600 } } : response;
		return { config: request, headers: {}, status: 200, ...reply };
	};
	try {
		await node.function({ config, cognigy });
	} finally {
		axios.defaults.adapter = previous;
	}
	assert.equal(writes.length, 1, type);
	return { calls, write: writes[0], cognigy };
}

for (const { type, method, path, key, fields, params, body } of cases) {
	test(`${type} sends the expected request and stores the result once`, async () => {
		const record = { id: "789", label: type };
		const data = /^(list|search)/.test(type) ? { data: [record] } : record;
		const location = method === "get" ? "input" : "context";
		const { calls, write, cognigy } = await run(type, fields, { data: structuredClone(data) }, location);
		assert.deepEqual(calls.map(r => r.url), [tokenUrl, deskUrl + path]);
		const request = calls[1];
		assert.equal(request.method, method);
		assert.deepEqual(request.params, params);
		assert.deepEqual(request.data === undefined ? undefined : JSON.parse(request.data), body);
		assert.equal(request.headers.get("orgId"), "111");
		assert.equal(request.headers.get("Authorization"), "Zoho-oauthtoken offline");
		const target = "zohoDesk." + key;
		assert.deepEqual(write, location === "input" ? ["input", target, data] : ["context", target, data, "simple"]);
		assert.deepEqual(cognigy[location], { zohoDesk: { [key]: data } });
	});
}

for (const [type, fields, message] of [
	["listTicketAttachments", { ticketId: ".." }, /Ticket ID/],
	["createContact", { firstName: "Example" }, /Last Name/],
	["updateContact", contact, /at least one contact field/],
	["listAgents", { limit: "201" }, /Limit/],
	["listMailReplyAddresses", {}, /Department ID/],
	["updateTicketResolution", { ...ticket, content: "Example", isNotifyContact: "maybe" }, /Boolean/],
	["addTagToTicket", { ...ticket, tags: [] }, /at least one tag/],
	["removeTagFromTicket", { ...ticket, tags: [" "] }, /non-empty string/],
	["listTicketThreads", { ...ticket, rawQueryParams: "[]" }, /JSON object/],
	["addTicketComment", { ...ticket, content: "Example", attachmentIds: [88] }, /Attachment IDs/]
]) {
	test(`${type} rejects invalid fields before OAuth`, async () => {
		const { calls, write } = await run(type, fields);
		assert.equal(calls.length, 0);
		assert.match(write[2].error.message, message);
	});
}

test("service failures are sanitized and uncertain writes are never replayed", async () => {
	for (const { type, method, path, fields } of cases) {
		const { calls, write } = await run(type, fields, { status: 503, data: { message: "provider-diagnostic" } });
		assert.deepEqual(calls.map(r => r.url), [tokenUrl, deskUrl + path], type);
		assert.equal(write[2].error.status, 503, type);
		assert.equal(write[2].unconfirmed, method === "get" ? undefined : true, type);
		assert.doesNotMatch(JSON.stringify(write), /provider-diagnostic/, type);
	}
});
