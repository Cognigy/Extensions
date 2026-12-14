import { createExtension } from "@cognigy/extension-tools";
import { confluenceConnection } from "./connections/confluenceConnection";
import { confluenceConnector } from "./knowledge-connectors/confluenceConnector";
import { getAllPagesNode } from "./nodes/getAllPages";
import { getAttachmentsNode } from "./nodes/getAttachments";
import { getChildPagesNode } from "./nodes/getChildPages";
import { getPageNode } from "./nodes/getPage";
import { getSpacesNode } from "./nodes/getSpaces";
import { inspectTreeNode } from "./nodes/inspectTree";
import { searchNode } from "./nodes/search";
import { testConnectionNode } from "./nodes/testConnection";
export default createExtension({
	nodes: [
		searchNode,
		getAllPagesNode,
		testConnectionNode,
		getSpacesNode,
		getPageNode,
		getChildPagesNode,
		getAttachmentsNode,
		inspectTreeNode,
	],

	connections: [confluenceConnection],

	knowledge: [confluenceConnector],

	options: {
		label: "Confluence",
	},
});
