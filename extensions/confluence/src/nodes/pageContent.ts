import TurndownService from "turndown";
import {
	ConfluenceDataParser,
	normalizeStorage,
} from "../knowledge-connectors/helper/confluenceParser";
import { type ContentOptions, shorten } from "./common";
import type { Page } from "./getAllPages";

// Use the HTML parser for entity decoding and block boundaries without introducing Markdown.
function plainText(html: string): string {
	const service = new TurndownService({
		blankReplacement: (content, node) =>
			node.nodeName === "TIME"
				? (node as HTMLElement).getAttribute("datetime") || ""
				: content,
	});
	service.escape = (text) => text;
	service.addRule("plainText", {
		filter: () => true,
		replacement: (content, node, options) => {
			switch (node.nodeName) {
				case "SCRIPT":
				case "STYLE":
				case "NOSCRIPT":
				case "TEMPLATE":
				case "AC:TASK-ID":
				case "AC:TASK-STATUS":
				case "AC:PARAMETER":
					return "";
				case "BR":
				case "HR":
					return "\n";
				case "TD":
				case "TH":
					return content.trim() + (node.nextSibling ? "\t" : "");
				case "AC:TASK":
				case "LI":
				case "TR":
					return `\n${content.trim()}\n`;
				default:
					return options.defaultReplacement(content, node, options);
			}
		},
	});
	return service.turndown(normalizeStorage(html)).trim();
}

export function pageContent(
	page: Page,
	options: ContentOptions,
): {
	value?: string;
	truncated: boolean;
} {
	const html = page.body?.storage?.value;
	if (typeof html !== "string") return { truncated: true };
	let formatted = html;
	let truncated = false;
	if (options.format !== "html") {
		// Cap the source passed to the DOM parser independently of the output limit.
		const source = shorten(html, 1_000_000);
		truncated = source.length < html.length;
		try {
			formatted =
				options.format === "markdown"
					? new ConfluenceDataParser(source, page.title, 2).toMarkdown()
					: plainText(source);
		} catch {
			// A conversion failure must never fall back to exposing the raw body.
			return { truncated: true };
		}
	}
	const value = shorten(formatted, options.characters);
	return { value, truncated: truncated || value.length < formatted.length };
}
