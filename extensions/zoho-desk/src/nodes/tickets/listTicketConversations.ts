import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, connectionField, textField, ticketIdField } from "../../helpers/nodeFields";
import { buildQueryParams, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { integerInRange, requiredText } from "../../helpers/validation";

interface IListTicketConversationsConfig extends IZohoRequestConfig {
	ticketId: string;
	from?: string | number;
	limit?: string | number;
	rawQueryParams?: string | Record<string, unknown>;
}

interface IListTicketConversationsParams extends INodeFunctionBaseParams {
	config: IListTicketConversationsConfig;
}

export const listTicketConversationsNode = createNodeDescriptor({
	type: "listTicketConversations",
	defaultLabel: { default: "List Ticket Conversations" },
	summary: { default: "Lists conversations on a Zoho Desk ticket." },
	fields: [
		connectionField,
		ticketIdField,
		textField("from", "From", "Zero-based result offset.", false, "0"),
		textField("limit", "Limit", "Maximum number of conversations to return.", false, "25"),
		rawQueryField,
		...storageFields("zohoDesk.conversations")
	],
	sections: [
		{
			key: "options",
			label: {
				default: "Options"
			},
			defaultCollapsed: false,
			fields: [
				"ticketId",
				"from",
				"limit"
			]
		},
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"rawQueryParams"
			]
		},
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "section", key: "options" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: IListTicketConversationsParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: `/tickets/${encodeURIComponent(requiredText(config.ticketId, "Ticket ID"))}/conversations`,
			params: buildQueryParams(config.rawQueryParams, {
				from: integerInRange(config.from, "From", 0, 0, 4999),
				limit: integerInRange(config.limit, "Limit", 25, 1, 100)
			})
		}));
	}
});
