import { IConnectionSchema } from "@cognigy/extension-tools";

export const camundaConnection: IConnectionSchema = {
	type: "camunda",
	label: "Camunda Connection",
	fields: [
		{ fieldName: "baseUrl" },
		{ fieldName: "apiKey" }
	]
};

export interface ICamundaConnection {
	baseUrl: string;
	apiKey: string;
}
