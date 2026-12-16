import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { IContactFields, buildContactPayload, createContactTextFields } from "../../helpers/contacts";
import { ZOHO_DESK_COLOR, connectionField, jsonField } from "../../helpers/nodeFields";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";

interface ICreateContactConfig extends IZohoRequestConfig, IContactFields {
	lastName: string;
	additionalContactFields?: string | Record<string, unknown>;
}

interface ICreateContactParams extends INodeFunctionBaseParams {
	config: ICreateContactConfig;
}

export const createContactNode = createNodeDescriptor({
	type: "createContact",
	defaultLabel: { default: "Create Contact" },
	summary: { default: "Creates a Zoho Desk contact." },
	fields: [
		connectionField,
		...createContactTextFields,
		jsonField("additionalContactFields", "Additional Contact Fields", "{}", "Optional Zoho contact payload fields such as cf."),
		...storageFields("zohoDesk.contact")
	],
	sections: [
		{
			key: "contact",
			label: {
				default: "Contact"
			},
			defaultCollapsed: false,
			fields: [
				"firstName",
				"lastName",
				"email",
				"phone",
				"mobile"
			]
		},
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"secondaryEmail",
				"title",
				"type",
				"ownerId",
				"accountId",
				"language",
				"city",
				"state",
				"country",
				"street",
				"zip",
				"description",
				"facebook",
				"twitter",
				"additionalContactFields"
			]
		},
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "section", key: "contact" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: { color: ZOHO_DESK_COLOR },
	function: async ({ cognigy, config }: ICreateContactParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "POST",
			path: "/contacts",
			data: buildContactPayload(config, config.additionalContactFields, "Additional Contact Fields", true)
		}));
	}
});
