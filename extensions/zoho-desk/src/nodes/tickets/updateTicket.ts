import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { requireTicketReceipt } from "../../helpers/deskResults";
import { parseJsonObject } from "../../helpers/json";
import { ZOHO_DESK_COLOR, connectionField } from "../../helpers/nodeFields";
import { optionalBooleanParam } from "../../helpers/query";
import { storageFields, storageSection, storeResult, validateStorage } from "../../helpers/storage";
import { IStorageConfig, IZohoDeskConnection } from "../../helpers/types";
import { requiredText } from "../../helpers/validation";
import { serializeZohoError, zohoDeskRequest } from "../../helpers/zohoDeskClient";
import { ZohoValidationError } from "../../helpers/zohoErrors";

interface IUpdateTicketConfig extends IStorageConfig {
	connection: IZohoDeskConnection;
	ticketId: string;
	ticket: unknown;
	disableClosureNotification?: string;
}

interface IUpdateTicketParams extends INodeFunctionBaseParams {
	config: IUpdateTicketConfig;
}

const defaultTicketUpdate = `{
	"status": "Open"
}`;

export const updateTicketNode = createNodeDescriptor({
	type: "updateTicket",
	defaultLabel: {
		default: "Update Ticket"
	},
	summary: {
		default: "Updates a Zoho Desk ticket by ID."
	},
	fields: [
		connectionField,
		{
			key: "ticketId",
			label: {
				default: "Ticket ID"
			},
			type: "cognigyText",
			description: {
				default: "The Zoho Desk ticket ID."
			},
			params: {
				required: true
			}
		},
		{
			key: "ticket",
			label: {
				default: "Ticket Data"
			},
			type: "json",
			defaultValue: defaultTicketUpdate,
			description: {
				default: "Zoho Desk ticket fields to patch, such as status, priority, cf, assigneeId, or teamId."
			},
			params: {
				required: true
			}
		},
		{
			key: "disableClosureNotification",
			label: {
				default: "Disable Closure Notification"
			},
			type: "select",
			defaultValue: "",
			description: {
				default: "Optional Zoho query parameter for closure notification behavior."
			},
			params: {
				options: [
					{
						label: "Do not send parameter",
						value: ""
					},
					{
						label: "true",
						value: "true"
					},
					{
						label: "false",
						value: "false"
					}
				]
			}
		},
		...storageFields("zohoDesk.updatedTicket")
	],
	sections: [
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"disableClosureNotification"
			]
		},
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "ticketId" },
		{ type: "field", key: "ticket" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: {
		color: ZOHO_DESK_COLOR
	},
	function: async ({ cognigy, config }: IUpdateTicketParams) => {
		validateStorage(cognigy, config);
		let result: unknown;
		try {
			const ticket = parseJsonObject(config.ticket, "Ticket Data");
			if (Object.keys(ticket).length === 0) {
				throw new ZohoValidationError("Ticket Data must contain at least one field.");
			}

			const disableClosureNotification = optionalBooleanParam(config.disableClosureNotification);
			const params = disableClosureNotification !== undefined ? {
				disableClosureNotification
			} : undefined;
			const ticketId = requiredText(config.ticketId, "Ticket ID");
			result = await zohoDeskRequest(config.connection, {
				method: "PATCH",
				path: `/tickets/${encodeURIComponent(ticketId)}`,
				params,
				data: ticket
			});
			requireTicketReceipt(result, ticketId);
		} catch (error) {
			storeResult(cognigy, config, serializeZohoError(error));
			return;
		}
		storeResult(cognigy, config, result, true);
	}
});
