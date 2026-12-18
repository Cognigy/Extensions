import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, booleanSelectField, connectionField, textField } from "../../helpers/nodeFields";
import { buildQueryParams, optionalBooleanParam, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { integerInRange, requiredText } from "../../helpers/validation";

interface IListMailReplyAddressesConfig extends IZohoRequestConfig {
	departmentId: string;
	isActive?: "" | "true" | "false" | boolean;
	from?: string | number;
	limit?: string | number;
	rawQueryParams?: string | Record<string, unknown>;
}

interface IListMailReplyAddressesParams extends INodeFunctionBaseParams {
	config: IListMailReplyAddressesConfig;
}

export const listMailReplyAddressesNode = createNodeDescriptor({
	type: "listMailReplyAddresses",
	defaultLabel: { default: "List Mail Reply Addresses" },
	summary: { default: "Lists configured Zoho Desk mail reply addresses for a department." },
	fields: [
		connectionField,
		textField("departmentId", "Department ID", "Department to list reply addresses for.", true),
		booleanSelectField("isActive", "Is Active"),
		textField("from", "From", "Zero-based result offset.", false, "0"),
		textField("limit", "Limit", "Maximum number of addresses to return.", false, "25"),
		rawQueryField,
		...storageFields("zohoDesk.mailReplyAddresses")
	],
	sections: [
		{
			key: "filters",
			label: {
				default: "Filters"
			},
			defaultCollapsed: false,
			fields: [
				"departmentId",
				"isActive",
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
		{ type: "section", key: "filters" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: IListMailReplyAddressesParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: "/mailReplyAddress",
			params: buildQueryParams(config.rawQueryParams, {
				departmentId: requiredText(config.departmentId, "Department ID"),
				isActive: optionalBooleanParam(config.isActive),
				from: integerInRange(config.from, "From", 0, 0, 4999),
				limit: integerInRange(config.limit, "Limit", 25, 1, 100)
			})
		}));
	}
});
