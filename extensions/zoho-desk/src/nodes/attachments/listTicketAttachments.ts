import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ticketAttachmentPath } from "../../helpers/attachments";
import { ZOHO_DESK_COLOR, booleanSelectField, connectionField, textField, ticketIdField } from "../../helpers/nodeFields";
import { buildQueryParams, optionalBooleanParam, rawQueryField } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { integerInRange, optionalText } from "../../helpers/validation";

interface IListTicketAttachmentsConfig extends IZohoRequestConfig {
	ticketId: string;
	from?: string | number;
	limit?: string | number;
	sortBy?: string;
	isPublic?: "" | "true" | "false" | boolean;
	include?: string;
	rawQueryParams?: string | Record<string, unknown>;
}

interface IListTicketAttachmentsParams extends INodeFunctionBaseParams {
	config: IListTicketAttachmentsConfig;
}

export const listTicketAttachmentsNode = createNodeDescriptor({
	type: "listTicketAttachments",
	defaultLabel: { default: "List Ticket Attachments" },
	summary: { default: "Lists attachments on a Zoho Desk ticket." },
	fields: [
		connectionField,
		ticketIdField,
		textField("from", "From", "Zero-based result offset.", false, "0"),
		textField("limit", "Limit", "Maximum number of attachments to return.", false, "25"),
		textField("sortBy", "Sort By", "Optional Zoho sort expression, for example createdTime or -createdTime."),
		booleanSelectField("isPublic", "Is Public"),
		textField("include", "Include", "Optional secondary data. Zoho supports creator."),
		rawQueryField,
		...storageFields("zohoDesk.attachments")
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
				"sortBy",
				"isPublic",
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
	function: async ({ cognigy, config }: IListTicketAttachmentsParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: ticketAttachmentPath(config.ticketId),
			params: buildQueryParams(config.rawQueryParams, {
				from: integerInRange(config.from, "From", 0, 0, 4999),
				limit: integerInRange(config.limit, "Limit", 25, 1, 100),
				sortBy: optionalText(config.sortBy),
				isPublic: optionalBooleanParam(config.isPublic),
				include: optionalText(config.include)
			})
		}));
	}
});
