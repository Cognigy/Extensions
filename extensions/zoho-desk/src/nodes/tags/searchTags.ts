import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, connectionField, departmentIdField, textField } from "../../helpers/nodeFields";
import { buildQueryParams, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { integerInRange, optionalText, requiredText } from "../../helpers/validation";

interface ISearchTagsConfig extends IZohoRequestConfig {
	departmentId: string;
	searchVal?: string;
	from?: string | number;
	limit?: string | number;
	rawQueryParams?: string | Record<string, unknown>;
}

interface ISearchTagsParams extends INodeFunctionBaseParams {
	config: ISearchTagsConfig;
}

export const searchTagsNode = createNodeDescriptor({
	type: "searchTags",
	defaultLabel: { default: "Search Tags" },
	summary: { default: "Searches tags in a Zoho Desk department." },
	fields: [
		connectionField,
		departmentIdField,
		textField("searchVal", "Search Value", "Search keyword related to the tag."),
		textField("from", "From", "Zero-based result offset.", false, "0"),
		textField("limit", "Limit", "Maximum number of tags to return.", false, "25"),
		rawQueryField,
		...storageFields("zohoDesk.tags")
	],
	sections: [
		{
			key: "search",
			label: {
				default: "Search"
			},
			defaultCollapsed: false,
			fields: [
				"departmentId",
				"searchVal",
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
		{ type: "section", key: "search" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: ISearchTagsParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: "/tags/search",
			params: buildQueryParams(config.rawQueryParams, {
				departmentId: requiredText(config.departmentId, "Department ID"),
				searchVal: optionalText(config.searchVal),
				from: integerInRange(config.from, "From", 0, 0, 4999),
				limit: integerInRange(config.limit, "Limit", 25, 1, 100)
			})
		}));
	}
});
