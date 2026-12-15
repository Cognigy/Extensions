import {
	Client,
	type Connection,
	discoverGateway,
	invalid,
	parseHttps,
	type Reply,
} from "../../client";
import type { Links } from "../../pagination";

type Linked = { _links?: Links };

// A configured gateway and the URL in the connector must refer to the same
// tenant. Response links can name a different alias, but cannot select a host
// for authenticated calls. Cache only successful checks, for this run only.
export class KnowledgeClient extends Client {
	private readonly verified = new Set<string>();
	private readonly pending = new Map<string, Promise<void>>();
	constructor(connection: Connection, site?: string) {
		super(connection);
		if (site) this.verified.add(site);
		if (!this.gateway) this.verified.add(new URL(this.base).origin);
	}

	private async verify(origin: string) {
		if (this.verified.has(origin)) return;
		if (
			!this.gateway ||
			!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/i.test(origin)
		)
			invalid("Unexpected site in the Confluence response.");
		let task = this.pending.get(origin);
		if (!task) {
			task = discoverGateway(new URL(origin)).then((base) => {
				if (base.toLowerCase() !== this.base.toLowerCase())
					invalid(
						"Confluence returned links from a different site. Check the Cloud ID.",
					);
				this.verified.add(origin);
			});
			this.pending.set(origin, task);
		}
		await task;
	}

	private async checkLinks(item: Linked) {
		const links = item?._links;
		for (const value of [links?.base, links?.webui]) {
			if (!value) continue;
			if (
				typeof value !== "string" ||
				value.trim() !== value ||
				/[\t\r\n]/.test(value) ||
				value.includes("\\") ||
				value.startsWith("//")
			)
				invalid("Invalid Confluence site link.");
			// A relative web UI path cannot change the site used for citations.
			if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) continue;
			const url = parseHttps(value);
			if (
				this.gateway &&
				url.origin === "https://api.atlassian.com" &&
				value === links.base &&
				value !== links.webui
			) {
				if (
					!/^\/(?:wiki\/?)?$/.test(url.pathname) &&
					!`${url.href}/`
						.toLowerCase()
						.startsWith(`${this.base}/`.toLowerCase())
				)
					invalid("Unexpected Cloud ID in Confluence response.");
				continue;
			}
			await this.verify(url.origin);
		}
	}

	override async get<T>(
		path: string,
		params?: URLSearchParams,
	): Promise<Reply<T>> {
		const result = await super.get<T>(path, params);
		const data = result.data as Linked & { results?: Linked[] };
		await this.checkLinks(data);
		if (Array.isArray(data?.results))
			for (const item of data.results) await this.checkLinks(item);
		return result;
	}
}
