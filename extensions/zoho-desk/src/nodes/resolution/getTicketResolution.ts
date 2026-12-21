import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { ZOHO_DESK_COLOR, connectionField, ticketIdField } from "../../helpers/nodeFields";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { requiredText } from "../../helpers/validation";

interface IGetTicketResolutionConfig extends IZohoRequestConfig {
	ticketId: string;
}

interface IGetTicketResolutionParams extends INodeFunctionBaseParams {
	config: IGetTicketResolutionConfig;
}

export const getTicketResolutionNode = createNodeDescriptor({
	type: "getTicketResolution",
	defaultLabel: { default: "Get Ticket Resolution" },
	summary: { default: "Gets the resolution details for a Zoho Desk ticket." },
	fields: [
		connectionField,
		ticketIdField,
		...storageFields("zohoDesk.resolution")
	],
	sections: [storageSection],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "ticketId" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: IGetTicketResolutionParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "GET",
			path: `/tickets/${encodeURIComponent(requiredText(config.ticketId, "Ticket ID"))}/resolution`
		}));
	}
});
