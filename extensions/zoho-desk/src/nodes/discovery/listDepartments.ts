import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, booleanSelectField, connectionField, paginationFields, textField } from "../../helpers/nodeFields";
import { buildQueryParams, optionalBooleanParam, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { integerInRange, optionalText } from "../../helpers/validation";

interface IListDepartmentsConfig extends IZohoRequestConfig {
	isEnabled?: "" | "true" | "false" | boolean;
	searchStr?: string;
	chatStatus?: string;
	from?: string | number;
	limit?: string | number;
	rawQueryParams?: string | Record<string, unknown>;
}

interface IListDepartmentsParams extends INodeFunctionBaseParams {
	config: IListDepartmentsConfig;
}

export const listDepartmentsNode = createNodeDescriptor({
	type: "listDepartments",
	defaultLabel: { default: "List Departments" },
	summary: { default: "Lists Zoho Desk departments." },
	fields: [
		connectionField,
		booleanSelectField("isEnabled", "Is Enabled"),
		textField("searchStr", "Search String", "Optional department search text."),
		textField("chatStatus", "Chat Status", "Optional Zoho chat status filter."),
		...paginationFields,
		rawQueryField,
		...storageFields("zohoDesk.departments")
	],
	sections: [
		{
			key: "filters",
			label: {
				default: "Filters"
			},
			defaultCollapsed: false,
			fields: [
				"isEnabled",
				"searchStr",
				"chatStatus",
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
	function: async ({ cognigy, config }: IListDepartmentsParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: "/departments",
			params: buildQueryParams(config.rawQueryParams, {
				isEnabled: optionalBooleanParam(config.isEnabled),
				searchStr: optionalText(config.searchStr),
				chatStatus: optionalText(config.chatStatus),
				from: integerInRange(config.from, "From", 0, 0, 4999),
				limit: integerInRange(config.limit, "Limit", 25, 1, 200)
			})
		}));
	}
});
