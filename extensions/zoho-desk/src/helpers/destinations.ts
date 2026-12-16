import { lookup } from "dns";
import { Agent } from "https";
import { BlockList, isIP, LookupFunction } from "net";
import { requiredText } from "./validation";
import { ZohoValidationError } from "./zohoErrors";

/** Connection settings controlled by the administrator. Empty settings grant no access. */
const approvedDestinations = (value: string | undefined): string[] => {
	if (!value || typeof value !== "string" || value.trim() === "-") {
		return [];
	}

	return value.split(/[,\r\n]/).map(entry => entry.trim()).filter(Boolean);
};

const parseDownloadUrl = (value: string, originOnly: boolean): URL => {
	const invalid = new ZohoValidationError(originOnly
		? "Download origins must be HTTPS DNS origins without paths, queries or credentials."
		: "File URL must be an HTTPS URL with a DNS name and without credentials or fragments.");

	if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?(?:[/?]|$)/i.test(value) || /[\s\\#\p{Cc}]/u.test(value)
		|| (originOnly && !/^https:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i.test(value))) {
		throw invalid;
	}

	let url: URL;
	try {
		url = new URL(value);
	} catch (_error) {
		throw invalid;
	}

	// Literal addresses bypass the socket's DNS lookup. Require fully qualified DNS names.
	if (isIP(url.hostname) || !url.hostname.includes(".") || url.hostname.endsWith(".localhost")
		|| url.hostname.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
		throw invalid;
	}

	return url;
};

export const approvedDownloadUrl = (value: unknown, origins: string | undefined, headerOrigin?: string): string => {
	const url = parseDownloadUrl(requiredText(value, "File URL"), false);
	const approved = approvedDestinations(origins).map(entry => parseDownloadUrl(entry, true).origin);

	if (!approved.includes(url.origin)) {
		throw new ZohoValidationError("File URL origin is not approved by the Zoho Desk connection.");
	}

	if (headerOrigin !== undefined && parseDownloadUrl(headerOrigin, true).origin !== url.origin) {
		throw new ZohoValidationError("File URL Headers Origin does not match the File URL.");
	}

	return url.href;
};

// Exclude special-use and non-unicast ranges, including mapped and transition addresses.
// Reference: IANA IPv4 and IPv6 Special-Purpose Address Registries.
const excluded = new BlockList();
for (const subnet of [
	"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
	"192.0.0.0/24", "192.0.2.0/24", "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24",
	"192.168.0.0/16", "192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
	"224.0.0.0/3", "2001::/23", "2001:db8::/32", "2002::/16", "2620:4f:8000::/48", "3fff::/20"
]) {
	const [address, bits] = subnet.split("/");
	excluded.addSubnet(address, Number(bits), address.includes(":") ? "ipv6" : "ipv4");
}

const publicAddress = (address: string, family: number): boolean => {
	if (family !== isIP(address) || address.includes("%")) {
		return false;
	}

	if (family === 4) {
		return !excluded.check(address, "ipv4");
	}

	// Only global unicast 2000::/3, less the special-purpose networks above.
	return family === 6 && /^[23][\da-f]{3}:/i.test(address) && !excluded.check(address, "ipv6");
};

// Resolve at socket creation, rejecting mixed public/private answers. Only the exact checked
// addresses reach the socket. Use a separate pool so unrelated requests cannot supply sockets.
const publicLookup: LookupFunction = (hostname, options, callback) => {
	lookup(hostname, { ...options, all: true }, (error, answers) => {
		if (error || !answers?.length || !answers.every(answer => publicAddress(answer.address, answer.family))) {
			callback(new ZohoValidationError("File URL must resolve exclusively to public addresses."), "");
			return;
		}

		if (options.all) {
			callback(null, answers);
		} else {
			callback(null, answers[0].address, answers[0].family);
		}
	});
};

export const downloadAgent = new Agent({ lookup: publicLookup, keepAlive: true, timeout: 60000 });
