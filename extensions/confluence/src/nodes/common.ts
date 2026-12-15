import {
	createNodeDescriptor,
	type INodeDescriptor,
} from "@cognigy/extension-tools";
import {
	asError,
	type Category,
	Client,
	ConfluenceError,
	type Connection,
	invalid,
	requestState,
} from "../client";
import { validLabelName } from "../labels";
import type { Links } from "../pagination";

type Field = NonNullable<INodeDescriptor["fields"]>[number];
export interface Config {
	connection: Connection;
	query?: string;
	labels?: string;
	sortBy?: string;
	spaceKeys?: string;
	space?: string;
	page?: string;
	cursor?: string;
	maxResults?: number;
	includeContent?: boolean;
	includeLabels?: boolean;
	contentFormat?: string;
	maxCharacters?: number;
	storeLocation?: string;
	inputKey?: string;
	contextKey?: string;
	debugMode?: boolean;
}
export interface Report {
	success: boolean;
	errorCategory?: Category;
	httpStatus: number | null;
	node: string;
	spaceKeys: string[];
	responseTimeMs: number;
	responseBytes: number;
	resultCount: number;
	truncated: boolean;
	hasMore: boolean;
	gatewayUsed: boolean;
	retryCount: number;
}
export const bytes = (value: unknown) =>
	Buffer.byteLength(JSON.stringify(value), "utf8");
export const fits = (value: unknown) => bytes(value) <= 450000;

export function limitField(defaultValue = 5): Field {
	return {
		key: "maxResults",
		label: "Maximum Results",
		type: "number",
		defaultValue,
		description: "Maximum number of results (1–100).",
		params: { required: false },
	};
}
export function contentFields(includeByDefault = false): Field[] {
	return [
		{
			key: "contentFormat",
			label: "Content Format",
			type: "select",
			defaultValue: "legacy",
			description:
				"Choose how to return page content. The default uses the existing Include Page Content setting.",
			params: {
				required: false,
				options: [
					{ label: "Use Include Page Content setting", value: "legacy" },
					{ label: "Metadata only", value: "metadata" },
					{ label: "Plain Text", value: "plainText" },
					{ label: "Markdown", value: "markdown" },
					{ label: "HTML", value: "html" },
				],
			},
		},
		{
			key: "includeContent",
			label: "Include Page Content",
			type: "toggle",
			defaultValue: includeByDefault,
			description:
				"Off returns metadata only. On includes Confluence storage HTML.",
			condition: { key: "contentFormat", value: "legacy" },
			params: { required: false },
		},
		{
			key: "maxCharacters",
			label: "Maximum Characters per Page",
			type: "number",
			defaultValue: 5000,
			description:
				"Applies after conversion when content is included. Shortened HTML or Markdown may be incomplete.",
			condition: {
				key: "contentFormat",
				value: ["legacy", "plainText", "markdown", "html"],
			},
			params: { required: false },
		},
	];
}
export function filterFields(defaultSort: "relevance" | "id"): Field[] {
	return [
		{
			key: "labels",
			label: "Labels",
			type: "cognigyText",
			description:
				"Match any comma-separated label, for example onboarding, policies. Leave blank for all labels.",
			params: { required: false },
		},
		{
			key: "sortBy",
			label: "Sort By",
			type: "select",
			defaultValue: defaultSort,
			description:
				"Relevance uses Confluence's default order. Saved nodes without a sort setting keep ID order.",
			params: {
				required: false,
				options: [
					{ label: "Relevance", value: "relevance" },
					{ label: "Last modified (newest first)", value: "modified" },
					{ label: "Title (A–Z)", value: "title" },
					{ label: "ID (ascending)", value: "id" },
				],
			},
		},
	];
}
export function spaceField(required: boolean): Field {
	return {
		key: required ? "space" : "spaceKeys",
		label: "Space Keys",
		type: "cognigyText",
		description:
			"Enter comma-separated keys (HR, IT). " +
			(required
				? "At least one key is required."
				: "Leave empty to search all accessible spaces."),
		params: { required },
	};
}

function positive(
	value: unknown,
	fallback: number,
	maximum: number,
	label: string,
): number {
	if (value == null || value === "") return fallback;
	const n = Number(value);
	if (!Number.isSafeInteger(n) || n < 1 || n > maximum)
		invalid(`${label} must be an integer from 1 to ${maximum}.`);
	return n;
}
export const limitOf = (config: Config, fallback = 5) =>
	positive(config.maxResults, fallback, 100, "Maximum Results");
export interface ContentOptions {
	format: "html" | "plainText" | "markdown";
	characters: number;
}

// Saved 6.0 nodes have no new filters, limits or content settings.
export function isSavedListing(config: Config): boolean {
	return (
		config.maxResults == null &&
		config.maxCharacters == null &&
		config.includeContent == null &&
		!config.contentFormat &&
		!config.sortBy &&
		!config.labels &&
		!config.spaceKeys
	);
}

export function contentOf(
	config: Config,
	includeByDefault = false,
): ContentOptions | undefined {
	let format = config.contentFormat;
	if (format == null || format === "" || format === "legacy")
		format = (config.includeContent ?? includeByDefault) ? "html" : "metadata";
	if (format === "metadata") return undefined;
	if (format !== "html" && format !== "plainText" && format !== "markdown")
		invalid("Choose a supported Content Format.");
	return {
		format,
		characters: positive(
			config.maxCharacters,
			includeByDefault && isSavedListing(config) ? 450000 : 5000,
			450000,
			"Maximum Characters per Page",
		),
	};
}

export function spaceKeys(
	value: string | undefined,
	required: boolean,
): string[] {
	if (value == null || (typeof value === "string" && !value.trim())) {
		if (required) invalid("Space Keys requires at least one key.");
		return [];
	}
	if (typeof value !== "string")
		invalid("Space Keys must be comma-separated text.");
	const keys = Array.from(
		new Set(
			value
				.split(",")
				.map((key) => key.trim())
				.filter(Boolean),
		),
	);
	if (!keys.length || keys.some((k) => /["\\\s]/.test(k)))
		invalid(
			"Space Keys must contain comma-separated keys without spaces, quotes or backslashes.",
		);
	return keys;
}
function cqlFilter(field: "space" | "label", keys: string[]): string {
	if (!keys.length) return "";
	const quoted = keys.map((k) => JSON.stringify(k));
	return keys.length === 1
		? `${field}=${quoted[0]}`
		: `${field} in (${quoted.join(", ")})`;
}
function parseLabels(labels: string | undefined): string[] {
	if (labels == null) return [];
	if (typeof labels !== "string" || labels.length > 2048)
		invalid("Labels must be comma-separated text of up to 2048 characters.");
	if (!labels.trim()) return [];
	const values = Array.from(
		new Set(
			labels
				.toLowerCase()
				.split(",")
				.map((label) => label.trim())
				.filter(Boolean),
		),
	);
	if (!values.length || values.some((label) => !validLabelName(label)))
		invalid(
			"Use comma-separated labels containing letters, digits, underscores, dots, colons or hyphens.",
		);
	return values;
}

export function pageCql(
	keys: string[],
	config: Config,
	query?: string,
): string {
	const filters = [
		"type=page",
		cqlFilter("space", keys),
		cqlFilter("label", parseLabels(config.labels)),
		query ? `text~${JSON.stringify(query)}` : "",
	]
		.filter(Boolean)
		.join(" and ");
	// Saved nodes without a sort setting used ID order before the selector existed.
	switch (config.sortBy ?? "id") {
		case "relevance":
			return filters;
		case "modified":
			return `${filters} order by lastmodified desc`;
		case "title":
			return `${filters} order by title asc`;
		case "":
		case "id":
			return `${filters} order by id asc`;
		default:
			invalid("Choose a supported Sort By value.");
	}
}
export function shorten(value: string, limit: number): string {
	if (value.length <= limit) return value;
	let end = 0;
	for (const ch of value) {
		if (limit-- <= 0) break;
		end += ch.length;
	}
	return value.slice(0, end);
}

// Confluence gateway responses may contain a site base, a relative web UI path or both.
export function webLink(
	item: Links | undefined,
	list: Links | undefined,
	domain: string,
	fallback: string,
): string {
	const web = item?.webui;
	let path = fallback;
	if (web?.startsWith("/") && !web.startsWith("//") && !web.includes("\\")) {
		const clean = web.split(/[?#]/, 1)[0];
		if (!clean.endsWith("/viewpage.action"))
			path = clean.startsWith("/wiki/") ? clean : `/wiki${clean}`;
	}
	for (const base of [
		web,
		item?.base,
		list?.base,
		item?.self,
		list?.self,
		domain,
	]) {
		if (typeof base !== "string" || !base.startsWith("https://")) continue;
		try {
			const url = new URL(base);
			if (url.hostname === "api.atlassian.com" || url.username || url.password)
				continue;
			if (
				url.origin !== new URL(domain).origin &&
				!/^[a-z0-9-]+\.atlassian\.net$/i.test(url.host)
			)
				continue;
			if (base === web && !url.pathname.endsWith("/viewpage.action"))
				return url.origin + url.pathname;
			return url.origin + path;
		} catch {
			/* Try the next source for the site origin. */
		}
	}
	return path;
}

interface Spec {
	type: string;
	name: string;
	key: string;
	fields: Field[];
	preview?: string;
	run: (client: Client, config: Config, report: Report) => Promise<unknown>;
}

export function flowNode(spec: Spec) {
	const fields: Field[] = [
		{
			key: "connection",
			label: "Confluence Connection",
			type: "connection",
			params: { connectionType: "confluence", required: true },
		},
		...spec.fields,
		{
			key: "debugMode",
			type: "toggle",
			label: "Debug Mode",
			defaultValue: false,
			params: { required: false },
			description:
				"Store diagnostics separately in confluence.debug in the same location as the result.",
		},
	];
	const storage: Field[] = [
		{
			key: "storeLocation",
			type: "select",
			label: "Where to store the result",
			defaultValue: "input",
			params: {
				options: [
					{ label: "Input", value: "input" },
					{ label: "Context", value: "context" },
				],
				required: true,
			},
		},
		...(["input", "context"] as const).map(
			(value): Field => ({
				key: `${value}Key`,
				type: "cognigyText",
				label: `${value === "input" ? "Input" : "Context"} Key to store Result`,
				defaultValue: spec.key,
				condition: { key: "storeLocation", value },
			}),
		),
	];
	return createNodeDescriptor({
		type: spec.type,
		defaultLabel: spec.name,
		appearance: { color: "#0052CC" },
		...(spec.preview
			? { preview: { type: "text" as const, key: spec.preview } }
			: {}),
		fields: [...fields, ...storage],
		sections: [
			{
				key: "storage",
				label: "Storage Option",
				defaultCollapsed: true,
				fields: storage.map((f) => f.key),
			},
		],
		form: [
			...fields.map((f) => ({ type: "field" as const, key: f.key })),
			{ type: "section", key: "storage" },
		],
		function: async ({ cognigy, config: raw }) => {
			const config = raw as Config;
			const start = Date.now();
			const state = requestState();
			const report: Report = {
				node: spec.name,
				success: true,
				httpStatus: null,
				spaceKeys: [],
				resultCount: 0,
				responseTimeMs: 0,
				responseBytes: 0,
				truncated: false,
				hasMore: false,
				gatewayUsed: false,
				retryCount: 0,
			};
			const context = config.storeLocation === "context";
			const key = (context ? config.contextKey : config.inputKey) || spec.key;
			const store = (key: string, value: unknown) =>
				context
					? cognigy.api.addToContext(key, value, "simple")
					: cognigy.api.addToInput(key, value);
			const conflict =
				key === "confluence" ||
				key === "confluence.debug" ||
				key.startsWith("confluence.debug.");
			let result: unknown;
			try {
				if (config.debugMode === true && conflict)
					invalid("Choose a result key separate from confluence.debug.");
				const client = new Client(config.connection, state);
				report.gatewayUsed = client.gateway;
				result = await spec.run(client, config, report);
				if (!fits(result))
					throw new ConfluenceError(
						"size",
						"Result exceeds 450000 bytes. Reduce Maximum Results or page content.",
					);
			} catch (error) {
				const failure = asError(error);
				report.success = false;
				report.errorCategory = failure.category;
				report.resultCount = 0;
				result = `[${failure.category}] ${failure.message}`;
			}
			if (spec.type !== "testConnection" || report.success)
				report.httpStatus = state.httpStatus;
			report.retryCount = state.retryCount;
			report.responseBytes = bytes(result);
			report.responseTimeMs = Date.now() - start;
			store(key, result);
			if (config.debugMode === true && !conflict) {
				// Diagnostic data is an allowlist, independent of raw results and exceptions.
				const { email, key: secret } = config.connection ?? {};
				report.spaceKeys = report.spaceKeys
					.slice(0, 100)
					.map((k) =>
						(secret && k.includes(secret)) ||
						(email && k.includes(email)) ||
						k.length > 128
							? "[redacted]"
							: k,
					);
				store("confluence.debug", report);
			}
		},
	});
}
