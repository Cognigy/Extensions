import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, connectionField, textField } from "../../helpers/nodeFields";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { requiredText } from "../../helpers/validation";

interface IReplaceTicketTagsConfig extends IZohoRequestConfig {
	tagId: string;
	replacementTagId: string;
}

interface IReplaceTicketTagsParams extends INodeFunctionBaseParams {
	config: IReplaceTicketTagsConfig;
}

export const replaceTicketTagsNode = createNodeDescriptor({
	type: "replaceTicketTags",
	defaultLabel: { default: "Replace Ticket Tags" },
	summary: { default: "Replaces one Zoho Desk tag with another tag across tickets." },
	fields: [
		connectionField,
		textField("tagId", "Tag ID", "Tag ID to replace.", true),
		textField("replacementTagId", "Replacement Tag ID", "Tag ID that should replace the current tag.", true),
		...storageFields("zohoDesk.ticketTags")
	],
	sections: [storageSection],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "tagId" },
		{ type: "field", key: "replacementTagId" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: IReplaceTicketTagsParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "PATCH",
			path: `/tags/${encodeURIComponent(requiredText(config.tagId, "Tag ID"))}/replace`,
			data: {
				id: requiredText(config.replacementTagId, "Replacement Tag ID")
			}
		}));
	}
});
