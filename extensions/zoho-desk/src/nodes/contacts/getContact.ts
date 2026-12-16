import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, connectionField, contactIdField, textField } from "../../helpers/nodeFields";
import { buildQueryParams, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { optionalText, requiredText } from "../../helpers/validation";

interface IGetContactConfig extends IZohoRequestConfig {
	contactId: string;
	include?: string;
	rawQueryParams?: string | Record<string, unknown>;
}

interface IGetContactParams extends INodeFunctionBaseParams {
	config: IGetContactConfig;
}

export const getContactNode = createNodeDescriptor({
	type: "getContact",
	defaultLabel: { default: "Get Contact" },
	summary: { default: "Gets a Zoho Desk contact by ID." },
	fields: [
		connectionField,
		contactIdField,
		textField("include", "Include", "Optional secondary data. Zoho supports accounts and owner."),
		rawQueryField,
		...storageFields("zohoDesk.contact")
	],
	sections: [
		{
			key: "options",
			label: {
				default: "Options"
			},
			defaultCollapsed: false,
			fields: [
				"contactId",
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
		{ type: "section", key: "options" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: IGetContactParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: `/contacts/${encodeURIComponent(requiredText(config.contactId, "Contact ID"))}`,
			params: buildQueryParams(config.rawQueryParams, {
				include: optionalText(config.include)
			})
		}));
	}
});
