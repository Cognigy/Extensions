import { createExtension } from "@cognigy/extension-tools";
import { anthropicConnection } from "./connections/anthropicConnection";
import { promptNode } from "./nodes/prompt";


export default createExtension({
	nodes: [
		promptNode,
	],

	connections: [
		anthropicConnection
	],

	options: {
		label: "Anthropic"
	}
});