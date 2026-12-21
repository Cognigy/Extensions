import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, connectionField, tagsField, ticketIdField } from "../../helpers/nodeFields";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { requiredTags } from "../../helpers/tags";
import { requiredText } from "../../helpers/validation";

interface IAddTagToTicketConfig extends IZohoRequestConfig {
	ticketId: string;
	tags: string | string[];
}

interface IAddTagToTicketParams extends INodeFunctionBaseParams {
	config: IAddTagToTicketConfig;
}

export const addTagToTicketNode = createNodeDescriptor({
	type: "addTagToTicket",
	defaultLabel: { default: "Add Tag to Ticket" },
	summary: { default: "Associates one or more tags with a Zoho Desk ticket." },
	fields: [
		connectionField,
		ticketIdField,
		tagsField,
		...storageFields("zohoDesk.ticketTags")
	],
	sections: [storageSection],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "ticketId" },
		{ type: "field", key: "tags" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: IAddTagToTicketParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "POST",
			path: `/tickets/${encodeURIComponent(requiredText(config.ticketId, "Ticket ID"))}/associateTag`,
			data: {
				tags: requiredTags(config.tags)
			}
		}));
	}
});
