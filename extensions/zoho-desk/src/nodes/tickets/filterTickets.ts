import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { readDeskList } from "../../helpers/deskResults";
import { parseJsonObject, pruneEmpty } from "../../helpers/json";
import { ZOHO_DESK_COLOR, connectionField, setChildNode } from "../../helpers/nodeFields";
import { prepareResult, storageFields, storageSection, storeResult, validateStorage } from "../../helpers/storage";
import { IStorageConfig, IZohoDeskConnection } from "../../helpers/types";
import { integerInRange, optionalText } from "../../helpers/validation";
import { serializeZohoError, zohoDeskRequest } from "../../helpers/zohoDeskClient";

interface IFilterTicketsConfig extends IStorageConfig {
	connection: IZohoDeskConnection;
	departmentId?: string;
	from?: string;
	limit?: string;
	subject?: string;
	email?: string;
	status?: string;
	priority?: string;
	ticketNumber?: string;
	contactId?: string;
	assigneeId?: string;
	sortBy?: string;
	customField1?: string;
	rawQueryParams?: unknown;
}

interface IFilterTicketsParams extends INodeFunctionBaseParams {
	config: IFilterTicketsConfig;
	childConfigs: any[];
}

const defaultRawQueryParams = "{}";

export const filterTicketsNode = createNodeDescriptor({
	type: "filterTickets",
	defaultLabel: {
		default: "Filter Tickets"
	},
	summary: {
		default: "Searches Zoho Desk tickets with common and raw query parameters."
	},
	fields: [
		connectionField,
		{
			key: "departmentId",
			label: {
				default: "Department ID"
			},
			type: "cognigyText",
			description: {
				default: "Optional Zoho department ID."
			}
		},
		{
			key: "from",
			label: {
				default: "From"
			},
			type: "cognigyText",
			defaultValue: "0",
			description: {
				default: "Zero-based result offset. Zoho supports 0 through 4999."
			}
		},
		{
			key: "limit",
			label: {
				default: "Limit"
			},
			type: "cognigyText",
			defaultValue: "10",
			description: {
				default: "Maximum number of tickets to return. Zoho supports 1 through 100."
			}
		},
		{
			key: "subject",
			label: {
				default: "Subject"
			},
			type: "cognigyText"
		},
		{
			key: "email",
			label: {
				default: "Email"
			},
			type: "cognigyText"
		},
		{
			key: "status",
			label: {
				default: "Status"
			},
			type: "cognigyText"
		},
		{
			key: "priority",
			label: {
				default: "Priority"
			},
			type: "cognigyText"
		},
		{
			key: "ticketNumber",
			label: {
				default: "Ticket Number"
			},
			type: "cognigyText"
		},
		{
			key: "contactId",
			label: {
				default: "Contact ID"
			},
			type: "cognigyText"
		},
		{
			key: "assigneeId",
			label: {
				default: "Assignee ID"
			},
			type: "cognigyText"
		},
		{
			key: "sortBy",
			label: {
				default: "Sort By"
			},
			type: "cognigyText",
			description: {
				default: "Optional Zoho sort field."
			}
		},
		{
			key: "customField1",
			label: {
				default: "Custom Field 1"
			},
			type: "cognigyText",
			description: {
				default: "Optional Zoho customField1 query value, for example apiName:value."
			}
		},
		{
			key: "rawQueryParams",
			label: {
				default: "Raw Query Parameters"
			},
			type: "json",
			defaultValue: defaultRawQueryParams,
			description: {
				default: "Additional Zoho /tickets/search query parameters as JSON."
			}
		},
		...storageFields("zohoDesk.tickets")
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
				"from",
				"limit",
				"subject",
				"email",
				"status",
				"priority",
				"ticketNumber"
			]
		},
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"contactId",
				"assigneeId",
				"sortBy",
				"customField1",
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
	appearance: {
		color: ZOHO_DESK_COLOR
	},
	dependencies: {
		children: [
			"onFoundTicketByFilter",
			"onNotFoundTicketsByFilter",
			"onErrorTicketsByFilter"
		]
	},
	function: async ({ cognigy, config, childConfigs }: IFilterTicketsParams) => {
		const { api } = cognigy;

		validateStorage(cognigy, config);
		let child: string;
		let result: unknown;
		try {
			const rawQueryParams = parseJsonObject(config.rawQueryParams, "Raw Query Parameters");
			const from = integerInRange(config.from, "From", 0, 0, 4999);
			const limit = integerInRange(config.limit, "Limit", 10, 1, 100);
			const params = {
				...rawQueryParams,
				...pruneEmpty({
					departmentId: optionalText(config.departmentId),
					from,
					limit,
					subject: optionalText(config.subject),
					email: optionalText(config.email),
					status: optionalText(config.status),
					priority: optionalText(config.priority),
					ticketNumber: optionalText(config.ticketNumber),
					contactId: optionalText(config.contactId),
					assigneeId: optionalText(config.assigneeId),
					sortBy: optionalText(config.sortBy),
					customField1: optionalText(config.customField1)
				})
			};
			result = await zohoDeskRequest(config.connection, {
				method: "GET",
				path: "/tickets/search",
				params
			});
			const tickets = readDeskList(result);
			const prepared = prepareResult(result ?? { data: [] }, false);
			child = prepared.error ? "onErrorTicketsByFilter" : tickets.length ? "onFoundTicketByFilter" : "onNotFoundTicketsByFilter";
			result = prepared;
		} catch (error) {
			child = "onErrorTicketsByFilter";
			result = serializeZohoError(error);
		}
		setChildNode(api, childConfigs, child);
		storeResult(cognigy, config, result);
	}
});
