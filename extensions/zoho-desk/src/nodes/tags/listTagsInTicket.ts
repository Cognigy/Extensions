import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, connectionField, ticketIdField } from "../../helpers/nodeFields";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { requiredText } from "../../helpers/validation";

interface IListTagsInTicketConfig extends IZohoRequestConfig {
	ticketId: string;
}

interface IListTagsInTicketParams extends INodeFunctionBaseParams {
	config: IListTagsInTicketConfig;
}

export const listTagsInTicketNode = createNodeDescriptor({
	type: "listTagsInTicket",
	defaultLabel: { default: "List Tags in Ticket" },
	summary: { default: "Lists tags currently associated with a Zoho Desk ticket." },
	fields: [
		connectionField,
		ticketIdField,
		...storageFields("zohoDesk.ticketTags")
	],
	sections: [storageSection],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "ticketId" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: IListTagsInTicketParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: `/tickets/${encodeURIComponent(requiredText(config.ticketId, "Ticket ID"))}/tags`
		}));
	}
});
