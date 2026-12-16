import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, connectionField, textField } from "../../helpers/nodeFields";
import { buildQueryParams, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { integerInRange, optionalText } from "../../helpers/validation";

interface IListContactsConfig extends IZohoRequestConfig {
	include?: string;
	from?: string | number;
	limit?: string | number;
	viewId?: string;
	sortBy?: string;
	fields?: string;
	rawQueryParams?: string | Record<string, unknown>;
}

interface IListContactsParams extends INodeFunctionBaseParams {
	config: IListContactsConfig;
}

export const listContactsNode = createNodeDescriptor({
	type: "listContacts",
	defaultLabel: { default: "List Contacts" },
	summary: { default: "Lists Zoho Desk contacts." },
	fields: [
		connectionField,
		textField("include", "Include", "Optional secondary data. Zoho supports accounts."),
		textField("from", "From", "Zero-based result offset.", false, "0"),
		textField("limit", "Limit", "Maximum number of contacts to return.", false, "25"),
		textField("viewId", "View ID", "Optional Zoho contact view ID."),
		textField("sortBy", "Sort By", "Optional sort field, for example firstName, lastName, createdTime, or -createdTime."),
		textField("fields", "Fields", "Optional comma-separated field API names."),
		rawQueryField,
		...storageFields("zohoDesk.contacts")
	],
	sections: [
		{
			key: "options",
			label: {
				default: "Options"
			},
			defaultCollapsed: false,
			fields: [
				"include",
				"from",
				"limit",
				"viewId",
				"sortBy",
				"fields"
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
	function: async ({ cognigy, config }: IListContactsParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: "/contacts",
			params: buildQueryParams(config.rawQueryParams, {
				include: optionalText(config.include),
				from: integerInRange(config.from, "From", 0, 0, 4999),
				limit: integerInRange(config.limit, "Limit", 25, 1, 100),
				viewId: optionalText(config.viewId),
				sortBy: optionalText(config.sortBy),
				fields: optionalText(config.fields)
			})
		}));
	}
});
