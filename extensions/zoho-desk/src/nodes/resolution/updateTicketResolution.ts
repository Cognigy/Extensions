import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { pruneEmpty } from "../../helpers/json";
import { ZOHO_DESK_COLOR, connectionField, selectField, textField, ticketIdField } from "../../helpers/nodeFields";
import { optionalBooleanParam } from "../../helpers/query";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { requiredText } from "../../helpers/validation";

interface IUpdateTicketResolutionConfig extends IZohoRequestConfig {
	ticketId: string;
	content: string;
	isNotifyContact: "false" | "true" | boolean;
}

interface IUpdateTicketResolutionParams extends INodeFunctionBaseParams {
	config: IUpdateTicketResolutionConfig;
}

export const updateTicketResolutionNode = createNodeDescriptor({
	type: "updateTicketResolution",
	defaultLabel: { default: "Update Ticket Resolution" },
	summary: { default: "Updates the resolution field for a Zoho Desk ticket." },
	fields: [
		connectionField,
		ticketIdField,
		textField("content", "Content", "Resolution content.", true),
		selectField("isNotifyContact", "Notify Contact", "false", [
			{
				label: "false",
				value: "false"
			},
			{
				label: "true",
				value: "true"
			}
		]),
		...storageFields("zohoDesk.resolution")
	],
	sections: [storageSection],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "ticketId" },
		{ type: "field", key: "content" },
		{ type: "field", key: "isNotifyContact" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: IUpdateTicketResolutionParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "PATCH",
			path: `/tickets/${encodeURIComponent(requiredText(config.ticketId, "Ticket ID"))}/resolution`,
			data: pruneEmpty({
				content: requiredText(config.content, "Content"),
				isNotifyContact: optionalBooleanParam(config.isNotifyContact)
			})
		}));
	}
});
