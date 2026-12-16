import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { requireDeskRecord } from "../../helpers/deskResults";
import { ZOHO_DESK_COLOR, connectionField, setChildNode } from "../../helpers/nodeFields";
import { prepareResult, storageFields, storageSection, storeResult, validateStorage } from "../../helpers/storage";
import { IStorageConfig, IZohoDeskConnection } from "../../helpers/types";
import { optionalText, requiredText } from "../../helpers/validation";
import { isZohoHttpStatus, serializeZohoError, zohoDeskRequest } from "../../helpers/zohoDeskClient";

interface IGetTicketConfig extends IStorageConfig {
	connection: IZohoDeskConnection;
	ticketId: string;
	include?: string;
}

interface IGetTicketParams extends INodeFunctionBaseParams {
	config: IGetTicketConfig;
	childConfigs: any[];
}

export const getTicketNode = createNodeDescriptor({
	type: "getTicket",
	defaultLabel: {
		default: "Get Ticket"
	},
	summary: {
		default: "Retrieves a Zoho Desk ticket by ID."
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
			key: "include",
			label: {
				default: "Include"
			},
			type: "cognigyText",
			description: {
				default: "Optional comma-separated Zoho include values, such as contacts,assignee,departments,team."
			}
		},
		...storageFields("zohoDesk.ticket")
	],
	sections: [
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"include"
			]
		},
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "ticketId" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: {
		color: ZOHO_DESK_COLOR
	},
	dependencies: {
		children: [
			"onFoundTicket",
			"onNotFoundTicket",
			"onErrorTicket"
		]
	},
	function: async ({ cognigy, config, childConfigs }: IGetTicketParams) => {
		const { api } = cognigy;

		validateStorage(cognigy, config);
		let child: string;
		let result: unknown;
		try {
			const ticketId = requiredText(config.ticketId, "Ticket ID");
			result = await zohoDeskRequest(config.connection, {
				method: "GET",
				path: `/tickets/${encodeURIComponent(ticketId)}`,
				params: optionalText(config.include) ? { include: optionalText(config.include) } : undefined
			});
			if (result !== null) {
				requireDeskRecord(result, false, ticketId);
			}
			const prepared = prepareResult(result, false);
			child = prepared?.error ? "onErrorTicket" : result === null ? "onNotFoundTicket" : "onFoundTicket";
			result = prepared;
		} catch (error) {
			child = isZohoHttpStatus(error, 404) ? "onNotFoundTicket" : "onErrorTicket";
			result = serializeZohoError(error);
		}
		setChildNode(api, childConfigs, child);
		storeResult(cognigy, config, result);
	}
});
