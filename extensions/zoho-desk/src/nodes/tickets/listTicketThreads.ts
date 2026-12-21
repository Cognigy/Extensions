import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, connectionField, textField, ticketIdField } from "../../helpers/nodeFields";
import { buildQueryParams, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { integerInRange, optionalText, requiredText } from "../../helpers/validation";

interface IListTicketThreadsConfig extends IZohoRequestConfig {
	ticketId: string;
	from?: string | number;
	limit?: string | number;
	sortBy?: string;
	rawQueryParams?: string | Record<string, unknown>;
}

interface IListTicketThreadsParams extends INodeFunctionBaseParams {
	config: IListTicketThreadsConfig;
}

export const listTicketThreadsNode = createNodeDescriptor({
	type: "listTicketThreads",
	defaultLabel: { default: "List Ticket Threads" },
	summary: { default: "Lists threads on a Zoho Desk ticket." },
	fields: [
		connectionField,
		ticketIdField,
		textField("from", "From", "Zero-based result offset.", false, "0"),
		textField("limit", "Limit", "Maximum number of threads to return.", false, "25"),
		textField("sortBy", "Sort By", "Optional Zoho sort expression, for example createdTime or -createdTime."),
		rawQueryField,
		...storageFields("zohoDesk.threads")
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
				"limit",
				"sortBy"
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
	function: async ({ cognigy, config }: IListTicketThreadsParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: `/tickets/${encodeURIComponent(requiredText(config.ticketId, "Ticket ID"))}/threads`,
			params: buildQueryParams(config.rawQueryParams, {
				from: integerInRange(config.from, "From", 0, 0, 4999),
				limit: integerInRange(config.limit, "Limit", 25, 1, 100),
				sortBy: optionalText(config.sortBy)
			})
		}));
	}
});
