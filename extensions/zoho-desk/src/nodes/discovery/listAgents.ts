import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, booleanSelectField, connectionField, paginationFields, textField } from "../../helpers/nodeFields";
import { buildQueryParams, optionalBooleanParam, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { integerInRange, optionalText } from "../../helpers/validation";

interface IListAgentsConfig extends IZohoRequestConfig {
	searchStr?: string;
	status?: string;
	departmentIds?: string;
	profileIds?: string;
	roleIds?: string;
	include?: string;
	sortOrder?: string;
	isConfirmed?: "" | "true" | "false" | boolean;
	isLightAgent?: "" | "true" | "false" | boolean;
	from?: string | number;
	limit?: string | number;
	rawQueryParams?: string | Record<string, unknown>;
}

interface IListAgentsParams extends INodeFunctionBaseParams {
	config: IListAgentsConfig;
}

export const listAgentsNode = createNodeDescriptor({
	type: "listAgents",
	defaultLabel: { default: "List Agents" },
	summary: { default: "Lists Zoho Desk agents." },
	fields: [
		connectionField,
		textField("searchStr", "Search String", "Optional agent search text."),
		textField("status", "Status", "Optional Zoho agent status."),
		textField("departmentIds", "Department IDs", "Optional comma-separated department IDs."),
		textField("profileIds", "Profile IDs", "Optional comma-separated profile IDs."),
		textField("roleIds", "Role IDs", "Optional comma-separated role IDs."),
		textField("include", "Include", "Optional secondary data to include."),
		textField("sortOrder", "Sort Order", "Optional Zoho sort order."),
		booleanSelectField("isConfirmed", "Is Confirmed"),
		booleanSelectField("isLightAgent", "Is Light Agent"),
		...paginationFields,
		rawQueryField,
		...storageFields("zohoDesk.agents")
	],
	sections: [
		{
			key: "filters",
			label: {
				default: "Filters"
			},
			defaultCollapsed: false,
			fields: [
				"searchStr",
				"status",
				"departmentIds",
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
				"profileIds",
				"roleIds",
				"include",
				"sortOrder",
				"isConfirmed",
				"isLightAgent",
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
	function: async ({ cognigy, config }: IListAgentsParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: "/agents",
			params: buildQueryParams(config.rawQueryParams, {
				searchStr: optionalText(config.searchStr),
				status: optionalText(config.status),
				departmentIds: optionalText(config.departmentIds),
				profileIds: optionalText(config.profileIds),
				roleIds: optionalText(config.roleIds),
				include: optionalText(config.include),
				sortOrder: optionalText(config.sortOrder),
				isConfirmed: optionalBooleanParam(config.isConfirmed),
				isLightAgent: optionalBooleanParam(config.isLightAgent),
				from: integerInRange(config.from, "From", 0, 0, 4999),
				limit: integerInRange(config.limit, "Limit", 25, 1, 200)
			})
		}));
	}
});
