import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { requireTicketReceipt } from "../../helpers/deskResults";
import { parseJsonStringArray, pruneEmpty } from "../../helpers/json";
import { ZOHO_DESK_COLOR, connectionField, jsonField, selectField, textField, ticketIdField } from "../../helpers/nodeFields";
import { optionalBooleanParam } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { optionalText, requiredText } from "../../helpers/validation";

interface IAddTicketCommentConfig extends IZohoRequestConfig {
	ticketId: string;
	content: string;
	contentType: "plainText" | "html";
	isPublic: "true" | "false" | boolean;
	attachmentIds?: string | string[];
}

interface IAddTicketCommentParams extends INodeFunctionBaseParams {
	config: IAddTicketCommentConfig;
}

export const addTicketCommentNode = createNodeDescriptor({
	type: "addTicketComment",
	defaultLabel: { default: "Add Ticket Comment" },
	summary: { default: "Adds a public or private comment to a Zoho Desk ticket." },
	fields: [
		connectionField,
		ticketIdField,
		textField("content", "Content", "Enter the comment in the format selected under Content Type.", true),
		selectField("contentType", "Content Type", "plainText", [
			{
				label: "Plain text",
				value: "plainText"
			},
			{
				label: "HTML",
				value: "html"
			}
		]),
		selectField("isPublic", "Is Public", "true", [
			{
				label: "true",
				value: "true"
			},
			{
				label: "false",
				value: "false"
			}
		]),
		jsonField("attachmentIds", "Attachment IDs", "[]", "Optional JSON array of existing Zoho attachment IDs."),
		...storageFields("zohoDesk.comment")
	],
	sections: [
		{
			key: "comment",
			label: {
				default: "Comment"
			},
			defaultCollapsed: false,
			fields: [
				"ticketId",
				"content",
				"isPublic",
				"contentType"
			]
		},
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"attachmentIds"
			]
		},
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "section", key: "comment" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: IAddTicketCommentParams) => {
		await executeZohoRequest(cognigy, config, () => {
			const attachmentIds = parseJsonStringArray(config.attachmentIds, "Attachment IDs");
			const payload = pruneEmpty({
				content: requiredText(config.content, "Content"),
				isPublic: optionalBooleanParam(config.isPublic),
				contentType: optionalText(config.contentType)
			});

			if (attachmentIds.length > 0) {
				payload.attachmentIds = attachmentIds;
			}

			return {
				method: "POST",
				path: `/tickets/${encodeURIComponent(requiredText(config.ticketId, "Ticket ID"))}/comments`,
				data: payload
			};
		}, requireTicketReceipt);
	}
});
