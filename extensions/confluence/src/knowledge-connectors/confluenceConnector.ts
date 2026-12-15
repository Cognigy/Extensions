import { createKnowledgeConnector } from "@cognigy/extension-tools";
import {
	type Connection,
	discoverGateway,
	invalid,
	normalizeDomain,
	parseHttps,
} from "../client";
import { KnowledgeClient } from "./helper/knowledgeClient";
import { getSpacePages } from "./helper/space";
import { getPages } from "./helper/utils";
import { syncPages } from "./sync";

async function resolveBase(
	site: URL,
	domain: string | undefined,
	useGateway: boolean,
) {
	const cloud = /^[a-z0-9-]+\.atlassian\.net$/i.test(site.host);
	const base = domain?.trim() ? normalizeDomain(domain) : undefined;
	const isGateway = base && new URL(base).hostname === "api.atlassian.com";
	if (!useGateway) {
		if ((base && new URL(base).origin !== site.origin) || (!base && !cloud))
			invalid(
				"Direct mode requires the configured site. Enable the gateway for a gateway Domain.",
			);
		return base ?? site.origin;
	}
	if (!cloud)
		invalid("Use the original https://<site>.atlassian.net Confluence URL.");
	if (base && !isGateway && new URL(base).origin !== site.origin)
		invalid("The configured site and Confluence URL must match.");
	const discovered = await discoverGateway(site);
	if (isGateway && discovered.toLowerCase() !== base.toLowerCase())
		invalid(
			"The configured Cloud ID does not match the Confluence site. Check Domain and Confluence URL.",
		);
	return isGateway ? base : discovered;
}
export const confluenceConnector = createKnowledgeConnector({
	type: "confluenceConnector",
	label: "Confluence",
	summary:
		"Import a page, folder or entire Confluence space and optionally its PDF attachments.",
	fields: [
		{
			key: "connection",
			label: "Confluence Connection",
			type: "connection",
			params: {
				connectionType: "confluence",
				required: true,
			},
		},
		{
			key: "confluenceUrl",
			label: "Confluence URL",
			type: "text",
			params: { required: false },
			description:
				"For a page or folder, enter its original URL and leave Space Key blank. For a space use only the site URL, e.g. https://example.atlassian.net. Optional with a configured Domain and Space Key.",
		},
		{
			key: "spaceKey",
			label: "Space Key",
			type: "text",
			params: { required: false },
			description:
				"Optional. One space key imports all visible current pages, regardless of depth. Do not combine with a page or folder URL. Changing scope can remove sources after a successful sync.",
		},
		{
			key: "useCloudGateway",
			label: "Use Atlassian Cloud Gateway",
			type: "toggle",
			params: { required: false },
			defaultValue: false,
			description:
				"Discover the Cloud ID or verify the configured gateway against the site. Leave off for direct site authentication.",
		},
		{
			key: "descendants",
			label: "Extract Descendants",
			type: "toggle",
			params: { required: true },
			defaultValue: true,
			description:
				"Include descendant pages. Always enabled for folders. Ignored for Space Key.",
		},
		{
			key: "maxDepth",
			label: "Maximum Depth",
			type: "number",
			params: { required: false },
			defaultValue: 5,
			description:
				"Read 1 to 5 levels below the page or folder. Ignored for Space Key. Reducing the depth can remove previously imported sources on a successful sync.",
		},
		{
			key: "includePdfs",
			label: "Include PDF Attachments",
			type: "toggle",
			params: { required: false },
			defaultValue: false,
			description:
				"Each PDF inherits the page's tags. Up to 10 MiB and 500 pages per file. PDFs without text are skipped with a warning and any previous copies are kept. No OCR. Turning this off removes PDF sources on the next complete sync.",
		},
		{
			key: "syncLabels",
			label: "Sync Confluence Labels to Source Tags",
			type: "toggle",
			params: { required: false },
			defaultValue: false,
			description:
				"Combine each page's global labels with the Source Tags below. Removed labels disappear at the next successful update. Maximum 50 unique tags per source.",
		},
		{
			key: "sourceTags",
			label: "Source Tags",
			type: "chipInput",
			defaultValue: ["confluence"],
			description:
				"Source tags can be used to filter the search scope from the Flow. Press ENTER to add a Source Tag.",
		},
	] as const,
	function: async ({ config, api, sources: currentSources }) => {
		const { connection, confluenceUrl, descendants, sourceTags } = config;
		const credentials = connection as Connection;
		const key = config.spaceKey?.trim() ?? "";
		const rawUrl = confluenceUrl?.trim() ?? "";
		const gateway = config.useCloudGateway === true;
		if (!key && !rawUrl) invalid("Enter a page or folder URL or a Space Key.");
		const url = rawUrl ? parseHttps(rawUrl) : undefined;
		if (
			key &&
			url &&
			(!/^\/(?:wiki\/?)?$/.test(url.pathname) || url.search || url.hash)
		) {
			invalid(
				"For Space Key import, use the site URL only. Clear Space Key to import a page or folder.",
			);
		}
		let domain: string;
		let site = url?.origin;
		if (url) {
			domain = await resolveBase(url, credentials?.domain, gateway);
		} else {
			const configured = normalizeDomain(credentials?.domain);
			const base = new URL(configured);
			if (base.hostname === "api.atlassian.com") {
				if (!gateway)
					invalid("Enable Use Atlassian Cloud Gateway for a gateway Domain.");
				domain = configured;
			} else {
				site = base.origin;
				domain = gateway ? await discoverGateway(base) : configured;
			}
		}

		const client = new KnowledgeClient({ ...credentials, domain }, site);
		const depth =
			config.maxDepth == null || String(config.maxDepth).trim() === ""
				? 5
				: Number(config.maxDepth);
		const pages = key
			? await getSpacePages(client, key)
			: await getPages(client, url, descendants, depth);
		await syncPages({
			client,
			pages,
			site,
			api,
			currentSources,
			syncLabels: config.syncLabels === true,
			includePdfs: config.includePdfs === true,
			configuredTags: sourceTags ?? [],
		});
	},
});
