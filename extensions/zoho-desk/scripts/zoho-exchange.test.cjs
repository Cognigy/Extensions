const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { main } = require("./zoho-exchange-self-client-code");

const env = {
	ZOHO_CLIENT_ID: "synthetic-id",
	ZOHO_CLIENT_SECRET: "synthetic-secret",
	ZOHO_SELF_CLIENT_CODE: "synthetic-grant",
	ZOHO_DATA_CENTER: "eu"
};
const reply = { access_token: "synthetic-access", refresh_token: "synthetic-refresh" };

function fixture(t) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zoho-offline-"));
	const file = path.join(dir, "token.txt");
	t.after(() => {
		if (fs.existsSync(file)) fs.unlinkSync(file);
		fs.rmdirSync(dir);
	});
	return file;
}

async function exchange(argv, response, run = main) {
	const messages = [];
	const calls = [];
	const log = (...args) => messages.push(args);
	const http = { post: async (...args) => {
		calls.push(args);
		if (response instanceof Error) throw response;
		return response;
	} };
	const status = await run(argv, env, { log, error: log }, http);
	assert.doesNotMatch(JSON.stringify(messages), /synthetic-/);
	return { status, calls, messages };
}

test("exchange stores only the refresh token in a new private file without printing credentials", async t => {
	const file = fixture(t);
	const { status, calls, messages } = await exchange(["--output-file", file], { status: 200, data: reply });
	assert.equal(status, 0, JSON.stringify(messages));
	assert.equal(calls.length, 1);
	const [url, body, options] = calls[0];
	assert.equal(url, "https://accounts.zoho.eu/oauth/v2/token");
	assert.equal(new URLSearchParams(body).get("code"), env.ZOHO_SELF_CLIENT_CODE);
	assert.equal(options.maxRedirects, 0);
	assert.equal(options.proxy, false);
	assert.ok(options.timeout > 0 && options.signal);
	assert.equal(fs.readFileSync(file, "utf8"), reply.refresh_token);
	if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0);
});

test("invalid settings and existing files do not consume the one-time grant", async t => {
	const file = fixture(t);
	fs.writeFileSync(file, "keep", { flag: "wx" });
	const unused = fixture(t);
	for (const args of [
		[], ["--output-file", file], ["--output-file", "relative.txt"],
		["--output-file", path.join(__dirname, "never-create.txt")],
		["--output-file", unused, "--clientSecret", env.ZOHO_CLIENT_SECRET],
		["--output-file", unused, "--code", env.ZOHO_SELF_CLIENT_CODE],
		["--output-file", unused, "--dataCenter", "constructor"]
	]) {
		const result = await exchange(args, { status: 200, data: reply });
		assert.equal(result.status, 1);
		assert.equal(result.calls.length, 0);
		assert.equal(fs.readFileSync(file, "utf8"), "keep");
	}
});

test("a nested CLI rejects checkout and worktree destinations before opening a file or exchanging a grant", async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "zoho-checkout-"));
	const extensions = path.join(root, "extensions");
	const project = path.join(extensions, "zoho-desk");
	const scripts = path.join(project, "scripts");
	const marker = path.join(root, ".git");
	const cli = path.join(scripts, "zoho-exchange-self-client-code.js");
	fs.mkdirSync(scripts, { recursive: true, mode: 0o700 });
	fs.copyFileSync(require.resolve("./zoho-exchange-self-client-code"), cli);
	t.after(() => {
		if (fs.existsSync(marker)) {
			if (fs.statSync(marker).isDirectory()) fs.rmdirSync(marker);
			else fs.unlinkSync(marker);
		}
		fs.unlinkSync(cli);
		for (const dir of [scripts, project, extensions, root]) fs.rmdirSync(dir);
	});
	const nested = require(cli).main;
	const check = async directory => {
		const target = path.join(directory, "token.txt");
		// Even a failed open (e.g. unavailable Windows ACL tools) must not mask a path check failure.
		const open = t.mock.method(fs, "openSync", () => { throw new Error("Unexpected output file"); });
		const result = await exchange(["--output-file", target], { status: 200, data: reply }, nested);
		open.mock.restore();
		assert.equal(open.mock.callCount(), 0);
		assert.equal(result.status, 1);
		assert.equal(result.calls.length, 0);
	};
	await check(project); // Standalone source distribution without Git metadata.
	fs.mkdirSync(marker);
	await check(root);
	fs.rmdirSync(marker);
	fs.writeFileSync(marker, "gitdir: ../worktrees/synthetic\n");
	await check(extensions);
});

test("redirects, OAuth errors, malformed replies and network failures leave no token or diagnostics", async t => {
	const file = fixture(t);
	for (const response of [
		{ status: 307, data: reply },
		{ status: 200, data: { error: "synthetic-denied", ...reply } },
		{ status: 200, data: { access_token: reply.access_token } },
		{ status: 200, data: { refresh_token: "synthetic-malformed\nreply" } },
		Object.assign(new Error("synthetic-network"), { response: { data: reply } })
	]) {
		const result = await exchange(["--output-file=" + file], response);
		assert.equal(result.status, 1);
		assert.equal(result.calls.length, 1);
		assert.equal(fs.existsSync(file), false);
	}
});
