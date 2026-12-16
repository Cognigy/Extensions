import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, connectionField, departmentIdField, textField } from "../../helpers/nodeFields";
import { buildQueryParams, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { integerInRange, optionalText, requiredText } from "../../helpers/validation";

interface IListTicketTagsConfig extends IZohoRequestConfig {
	departmentId: string;
	sortBy?: string;
	from?: string | number;
	limit?: string | number;
	rawQueryParams?: string | Record<string, unknown>;
}

interface IListTicketTagsParams extends INodeFunctionBaseParams {
	config: IListTicketTagsConfig;
}

export const listTicketTagsNode = createNodeDescriptor({
	type: "listTicketTags",
	defaultLabel: { default: "List Ticket Tags" },
	summary: { default: "Lists ticket tags configured in a Zoho Desk department." },
	fields: [
		connectionField,
		departmentIdField,
		textField("sortBy", "Sort By", "Optional sort field. Zoho supports createdTime or count."),
		textField("from", "From", "Zero-based result offset.", false, "0"),
		textField("limit", "Limit", "Maximum number of tags to return.", false, "25"),
		rawQueryField,
		...storageFields("zohoDesk.tags")
	],
	sections: [
		{
			key: "options",
			label: {
				default: "Options"
			},
			defaultCollapsed: false,
			fields: [
				"departmentId",
				"sortBy",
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
	function: async ({ cognigy, config }: IListTicketTagsParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: "/ticketTags",
			params: buildQueryParams(config.rawQueryParams, {
				departmentId: requiredText(config.departmentId, "Department ID"),
				sortBy: optionalText(config.sortBy),
				from: integerInRange(config.from, "From", 0, 0, 4999),
				limit: integerInRange(config.limit, "Limit", 25, 1, 100)
			})
		}));
	}
});
