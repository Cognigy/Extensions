import { invalid, malformed, parseHttps } from "../client";
import { type PageLabels, pageLabels } from "../labels";
import { contentFields, contentOf, fits, flowNode } from "./common";
import { asPage, omitContent, type Page } from "./getAllPages";

export function pageReference(input?: string): { id: string; site?: string } {
	const value = String(input ?? "").trim();
	if (/^\d+$/.test(value)) return { id: value };
	const url = parseHttps(value);
	const match = url.pathname.match(/\/pages\/(\d+)(?:\/|$)/);
	const id =
		match?.[1] ??
		(url.pathname.endsWith("/viewpage.action")
			? url.searchParams.get("pageId")
			: null);
	if (!id || !/^\d+$/.test(id))
		invalid("Enter a numeric page ID or the full Confluence page URL.");
	// User-provided URLs are never request destinations.
	return {
		id,
		site: /^[a-z0-9-]+\.atlassian\.net$/i.test(url.host)
			? url.origin
			: undefined,
	};
}

export const getPageNode = flowNode({
	type: "getPage",
	name: "Get Page",
	key: "confluence.page",
	preview: "page",
	fields: [
		{
			key: "page",
			label: "Page ID or URL",
			type: "cognigyText",
			description:
				"Numeric ID or full Confluence page URL. Requests always use the selected connection.",
			params: { required: true },
		},
		...contentFields(),
		{
			key: "includeLabels",
			label: "Include Labels",
			type: "toggle",
			defaultValue: false,
			description: "Include shared Confluence labels in the page result.",
			params: { required: false },
		},
	],
	async run(client, config, report) {
		const { id, site } = pageReference(config.page);
		const content = contentOf(config);
		const params = new URLSearchParams();
		if (content) params.set("body-format", "storage");
		if (config.includeLabels === true) params.set("include-labels", "true");
		const { data } = await client.get<Page & { labels?: PageLabels }>(
			`/wiki/api/v2/pages/${id}`,
			params,
		);
		if (data?.id !== id || typeof data.title !== "string")
			malformed("Invalid page details or mismatched page ID.");
		const result = asPage(
			data,
			undefined,
			client.gateway && site ? site : client.base,
			undefined,
			content,
		);
		if (data.spaceId) result.spaceId = data.spaceId;
		if (config.includeLabels === true)
			Object.assign(result, {
				labels: await pageLabels(client, id, data.labels),
			});
		if (content && !fits(result)) omitContent(result);
		report.truncated = !!result.contentTruncated;
		report.resultCount = 1;
		return result;
	},
});
