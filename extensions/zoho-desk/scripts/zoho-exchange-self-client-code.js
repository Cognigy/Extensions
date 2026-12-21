#!/usr/bin/env node

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const DATA_CENTER_URLS = {
	com: "https://accounts.zoho.com",
	eu: "https://accounts.zoho.eu",
	in: "https://accounts.zoho.in",
	"com.au": "https://accounts.zoho.com.au",
	jp: "https://accounts.zoho.jp",
	ca: "https://accounts.zohocloud.ca",
	sa: "https://accounts.zoho.sa",
	uk: "https://accounts.zoho.uk"
};
const REQUEST_TIMEOUT_MS = 10000;

const parseArgs = (args) => {
	const result = Object.create(null);

	for (let index = 0; index < args.length; index += 1) {
		const match = /^--(clientId|dataCenter|output-file)(?:=(.*))?$/.exec(args[index]);
		if (!match || match[1] in result) {
			throw new Error("Invalid option.");
		}
		const value = match[2] ?? args[++index];
		if (!value || value.startsWith("--") || !value.trim()) {
			throw new Error("Missing option value.");
		}
		result[match[1]] = value;
	}

	return result;
};

const requiredValue = (value, name) => {
	if (!value || !String(value).trim()) {
		throw new Error(`${name} is required.`);
	}

	return String(value).trim();
};

const normalizeDataCenter = (value) => {
	const dataCenter = (value || "com").trim().toLowerCase();

	if (!Object.hasOwn(DATA_CENTER_URLS, dataCenter)) {
		throw new Error(`dataCenter must be one of: ${Object.keys(DATA_CENTER_URLS).join(", ")}.`);
	}

	return dataCenter;
};

// Windows ignores the POSIX mode. Restrict the new, empty file before exchanging a code.
const restrictWindowsFile = (file) => {
	const system = path.join(process.env.SystemRoot, "System32");
	const run = (command, args) => execFileSync(path.join(system, command), args, {
		encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
		env: { SystemRoot: process.env.SystemRoot }
	});
	const identity = run("whoami.exe", ["/user", "/fo", "csv", "/nh"]);
	const sid = /"(S-1-\d+(?:-\d+)+)"\s*$/i.exec(identity);
	if (!sid) {
		throw new Error("Cannot determine file owner.");
	}
	run("icacls.exe", [file, "/inheritance:r", "/grant:r", "*" + sid[1] + ":F"]);
};

// A standalone package is protected too. In a monorepo the Git marker can be
// several levels up and may be a file (linked worktree) or a directory.
const checkoutRoot = () => {
	let root = fs.realpathSync(path.resolve(__dirname, ".."));
	for (let dir = root; ; dir = path.dirname(dir)) {
		if (fs.existsSync(path.join(dir, ".git"))) root = dir;
		if (path.dirname(dir) === dir) return root;
	}
};

const outputPath = (requested) => {
	if (!path.isAbsolute(requested) || /[\x00-\x1f]/.test(requested)) {
		throw new Error("Provide an absolute file path.");
	}
	const name = path.basename(requested);
	if (process.platform === "win32" && (
		!/^[a-z]:[\\/]/i.test(requested) || requested.slice(2).includes(":") ||
		/[<>?"*|]|[. ]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
	)) {
		throw new Error("Invalid local file name.");
	}
	const directory = fs.realpathSync(path.dirname(requested));
	const relative = path.relative(checkoutRoot(), directory);
	if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)) {
		throw new Error("Choose a directory outside this checkout.");
	}
	if (process.platform !== "win32") {
		const stat = fs.statSync(directory);
		if (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
			throw new Error("A private directory is required.");
		}
	}
	return path.join(directory, name);
};

const usage = "Set ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_SELF_CLIENT_CODE and optionally ZOHO_DATA_CENTER. " +
	"Run node scripts/zoho-exchange-self-client-code.js --output-file <absolute-private-file>.";

// No user input, OAuth response or caught error is ever interpolated into CLI messages.
const main = async (argv, env, logger = console, http) => {
	let file;
	let fd;
	let failure = usage;
	try {
		const args = parseArgs(argv);
		const dataCenter = normalizeDataCenter(args.dataCenter || env.ZOHO_DATA_CENTER);
		const body = new URLSearchParams({
			client_id: requiredValue(args.clientId || env.ZOHO_CLIENT_ID, "clientId"),
			client_secret: requiredValue(env.ZOHO_CLIENT_SECRET, "clientSecret"),
			grant_type: "authorization_code",
			code: requiredValue(env.ZOHO_SELF_CLIENT_CODE || env.ZOHO_CODE, "code")
		});
		if (!args["output-file"]) {
			throw new Error("Missing destination.");
		}

		failure = "Cannot create a new private file. Choose an unused absolute path in a private directory outside the checkout.";
		file = outputPath(args["output-file"]);
		fd = fs.openSync(file, "wx", 0o600);
		if (process.platform === "win32") {
			restrictWindowsFile(file);
		}

		failure = "Zoho exchange failed. Check the data center, credentials and grant code. A new code may be required.";
		const axios = http || require("axios");
		const response = await axios.post(DATA_CENTER_URLS[dataCenter] + "/oauth/v2/token", body.toString(), {
			headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
			timeout: REQUEST_TIMEOUT_MS,
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			maxRedirects: 0,
			maxContentLength: 65536,
			proxy: false
		});
		const token = response.data?.refresh_token;
		if (response.status !== 200 || response.data?.error || typeof token !== "string" || !/^[!-~]+$/.test(token)) {
			throw new Error("Missing refresh token.");
		}

		failure = "Could not save the refresh token. Check the destination and request a new grant code.";
		fs.writeFileSync(fd, token, "utf8");
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		fd = undefined;
		logger.log("Refresh token saved to the requested private file.");
		return 0;
	} catch {
		if (fd !== undefined) {
			try {
				fs.closeSync(fd);
			} catch {
				// Continue with cleanup, even after a failed write or close.
			}
			try {
				fs.unlinkSync(file);
			} catch {
				logger.error("Remove the incomplete output file from your private directory.");
			}
		}
		logger.error(failure);
		return 1;
	}
};

if (require.main === module) {
	main(process.argv.slice(2), process.env).then(status => { process.exitCode = status; });
}

module.exports = { main };
