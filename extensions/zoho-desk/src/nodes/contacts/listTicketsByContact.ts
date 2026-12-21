import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, booleanSelectField, connectionField, contactIdField, textField } from "../../helpers/nodeFields";
import { buildQueryParams, optionalBooleanParam, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { integerInRange, optionalText, requiredText } from "../../helpers/validation";

interface IListTicketsByContactConfig extends IZohoRequestConfig {
	contactId: string;
	departmentId?: string;
	from?: string | number;
	limit?: string | number;
	sortBy?: string;
	dueDate?: string;
	isSpam?: "" | "true" | "false" | boolean;
	include?: string;
	rawQueryParams?: string | Record<string, unknown>;
}

interface IListTicketsByContactParams extends INodeFunctionBaseParams {
	config: IListTicketsByContactConfig;
}

export const listTicketsByContactNode = createNodeDescriptor({
	type: "listTicketsByContact",
	defaultLabel: { default: "List Tickets by Contact" },
	summary: { default: "Lists tickets received from a specific Zoho Desk contact." },
	fields: [
		connectionField,
		contactIdField,
		textField("departmentId", "Department ID", "Optional department filter."),
		textField("from", "From", "Zero-based result offset.", false, "0"),
		textField("limit", "Limit", "Maximum number of tickets to return.", false, "25"),
		textField("sortBy", "Sort By", "Optional sort field, for example createdTime, modifiedTime, or -modifiedTime."),
		textField("dueDate", "Due Date", "Optional due date filter, for example overdue, today, tomorrow, currentWeek, or currentMonth."),
		booleanSelectField("isSpam", "Is Spam"),
		textField("include", "Include", "Optional secondary ticket data."),
		rawQueryField,
		...storageFields("zohoDesk.contactTickets")
	],
	sections: [
		{
			key: "filters",
			label: {
				default: "Filters"
			},
			defaultCollapsed: false,
			fields: [
				"contactId",
				"departmentId",
				"from",
				"limit",
				"sortBy",
				"dueDate",
				"isSpam",
				"include"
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
		{ type: "section", key: "filters" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: IListTicketsByContactParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: `/contacts/${encodeURIComponent(requiredText(config.contactId, "Contact ID"))}/tickets`,
			params: buildQueryParams(config.rawQueryParams, {
				departmentId: optionalText(config.departmentId),
				from: integerInRange(config.from, "From", 0, 0, 4999),
				limit: integerInRange(config.limit, "Limit", 25, 1, 100),
				sortBy: optionalText(config.sortBy),
				dueDate: optionalText(config.dueDate),
				isSpam: optionalBooleanParam(config.isSpam),
				include: optionalText(config.include)
			})
		}));
	}
});
