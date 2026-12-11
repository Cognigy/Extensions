import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import axios from "axios";
import { ICamundaConnection } from "../connections/camundaConnection";
import { buildInboundUrl } from "../helpers/buildInboundUrl";
import { cleanApiKey } from "../helpers/cleanApiKey";

// Cognigy stops an Extension Node after 20 seconds by default (configurable on premises). Stay just below
// that limit, so that a webhook which accepts the connection but never answers ends in the catch block
// below and the Flow continues on the "Failed" child. The Kofax Extension uses the same 19 second default.
const REQUEST_TIMEOUT_MS = 19000;

// The response is stored in the Input or Context object. Camunda answers with a few bytes, so a much larger
// response (also one that is inflated from a small compressed one) is an error.
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

export interface IStartProcessParams extends INodeFunctionBaseParams {
	config: {
		// Required in the editor, but not enforced at runtime: a Node without a selected Connection has none.
		connection?: ICamundaConnection;
		webhookId: string;
		text: string;
		data: object | string;
		storeLocation: string;
		inputKey: string;
		contextKey: string;
	};
}

const defaultData = {
	event: "claim_initiated",
	timestamp: "2026-09-08T20:06:00Z",
	customer: {
		id: "CUST-12345",
		name: "John Mitchell",
		policy_number: "AZ-HOME-7841029",
		phone: "{{input.userId}}",
		email: "john.mitchell@email.com"
	},
	claim: {
		type: "property_damage",
		coverage_type: "water_damage",
		incident_date: "2026-09-08T19:30:00Z",
		description: "Burst pipe in basement; water damage to insulation and drywall",
		estimated_loss: 15000,
		hazards_identified: [
			"mold_risk",
			"structural_damage_potential"
		],
		safety_concern: false,
		policy_tier: "premium"
	},
	conversation: {
		session_id: "{{input.sessionId}}",
		duration_seconds: 270,
		sentiment: "anxious_but_cooperative",
		agent_id: "cognigy_ai_agent_01"
	}
};

export const startProcessNode = createNodeDescriptor({
	type: "startProcess",
	defaultLabel: {
		default: "Start Process"
	},
	summary: {
		default: "Starts a Camunda process through an inbound webhook connector"
	},
	fields: [
		{
			key: "connection",
			label: {
				default: "Camunda Connection"
			},
			type: "connection",
			params: {
				connectionType: "camunda",
				required: true
			}
		},
		{
			key: "webhookId",
			label: {
				default: "Webhook ID"
			},
			type: "cognigyText",
			description: {
				default: "The Webhook ID of the BPMN start event in Camunda, i.e. the last part of the webhook URL after /inbound/. Use a fixed value, not text from the user"
			},
			params: {
				required: true
			}
		},
		{
			key: "text",
			label: {
				default: "Text"
			},
			type: "cognigyText",
			defaultValue: "{{input.text}}",
			description: {
				default: "The text that is sent to Camunda in the text property of the payload"
			}
		},
		{
			key: "data",
			label: {
				default: "Data"
			},
			type: "json",
			defaultValue: JSON.stringify(defaultData, null, 2),
			description: {
				default: "The business data that is sent to Camunda in the data property of the payload"
			},
			params: {
				required: true
			}
		},
		{
			key: "storeLocation",
			type: "select",
			label: {
				default: "Where to store the result",
				deDE: "Wo das Ergebnis gespeichert werden soll"
			},
			defaultValue: "input",
			params: {
				options: [
					{
						label: "Input",
						value: "input"
					},
					{
						label: "Context",
						value: "context"
					}
				],
				required: true
			}
		},
		{
			key: "inputKey",
			type: "cognigyText",
			label: {
				default: "Input Key to store Result",
				deDE: "Input Key zum Speichern des Ergebnisses"
			},
			defaultValue: "camunda",
			condition: {
				key: "storeLocation",
				value: "input"
			}
		},
		{
			key: "contextKey",
			type: "cognigyText",
			label: {
				default: "Context Key to store Result",
				deDE: "Context Key zum Speichern des Ergebnisses"
			},
			defaultValue: "camunda",
			condition: {
				key: "storeLocation",
				value: "context"
			}
		}
	],
	sections: [
		{
			key: "storage",
			label: {
				default: "Storage Option",
				deDE: "Speicheroption"
			},
			defaultCollapsed: true,
			fields: [
				"storeLocation",
				"inputKey",
				"contextKey"
			]
		}
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "webhookId" },
		{ type: "field", key: "text" },
		{ type: "field", key: "data" },
		{ type: "section", key: "storage" }
	],
	appearance: {
		color: "#FC5D0D"
	},
	dependencies: {
		children: [
			"onProcessStarted",
			"onProcessFailed"
		]
	},
	function: async ({ cognigy, config, childConfigs }: IStartProcessParams) => {
		const { api, input } = cognigy;
		const { connection, webhookId, text, data, storeLocation, inputKey, contextKey } = config;
		// Without a Connection there is no object to read, so the missing values are reported below.
		const { baseUrl, apiKey } = (connection || {}) as Partial<ICamundaConnection>;

		const storeResult = (result: object): void => {
			if (storeLocation === "context") {
				api.addToContext(contextKey, result, "simple");
			} else {
				// @ts-ignore
				api.addToInput(inputKey, result);
			}
		};

		try {
			const payload = {
				sessionId: input.sessionId,
				text,
				userId: input.userId,
				data: typeof data === "string" ? JSON.parse(data) : data,
				URLToken: input.URLToken
			};

			const url = buildInboundUrl(baseUrl, webhookId);
			const key = cleanApiKey(apiKey);

			const response = await axios({
				method: "post",
				url,
				headers: {
					"Accept": "application/json",
					"Content-Type": "application/json",
					"Authorization": `Bearer ${key}`
				},
				data: payload,
				timeout: REQUEST_TIMEOUT_MS,
				// The host is whatever the Connection says, so a redirect is not followed: a 307 or 308 would send
				// the payload to the address in the Location header, and a 301 or 302 would turn the POST into a GET.
				maxRedirects: 0,
				maxContentLength: MAX_RESPONSE_BYTES
			});

			const onStartedChild = childConfigs.find(child => child.type === "onProcessStarted");
			api.setNextNode(onStartedChild.id);

			storeResult({
				status: response.status,
				data: response.data
			});
		} catch (error) {
			api.log("error", `Camunda Start Process failed: ${error.message}`);

			const onFailedChild = childConfigs.find(child => child.type === "onProcessFailed");
			api.setNextNode(onFailedChild.id);

			storeResult({
				error: error.message,
				status: error.response?.status,
				data: error.response?.data
			});
		}
	}
});

export const onProcessStarted = createNodeDescriptor({
	type: "onProcessStarted",
	parentType: "startProcess",
	defaultLabel: {
		default: "Process Started"
	},
	constraints: {
		editable: false,
		deletable: false,
		creatable: false,
		movable: false,
		placement: {
			predecessor: {
				whitelist: []
			}
		}
	},
	appearance: {
		color: "#61d188",
		textColor: "white",
		variant: "mini",
		showIcon: false
	}
});

export const onProcessFailed = createNodeDescriptor({
	type: "onProcessFailed",
	parentType: "startProcess",
	defaultLabel: {
		default: "Failed"
	},
	constraints: {
		editable: false,
		deletable: false,
		creatable: false,
		movable: false,
		placement: {
			predecessor: {
				whitelist: []
			}
		}
	},
	appearance: {
		color: "#cf142b",
		textColor: "white",
		variant: "mini",
		showIcon: false
	}
});
