import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { IContactFields, buildContactPayload, updateContactTextFields } from "../../helpers/contacts";
import { ZOHO_DESK_COLOR, connectionField, contactIdField, jsonField } from "../../helpers/nodeFields";
import { IZohoRequestConfig, executeZohoRequest } from "../../helpers/request";
import { storageFields, storageSection } from "../../helpers/storage";
import { requiredText } from "../../helpers/validation";

interface IUpdateContactConfig extends IZohoRequestConfig, IContactFields {
	contactId: string;
	contactData?: string | Record<string, unknown>;
}

interface IUpdateContactParams extends INodeFunctionBaseParams {
	config: IUpdateContactConfig;
}

export const updateContactNode = createNodeDescriptor({
	type: "updateContact",
	defaultLabel: { default: "Update Contact" },
	summary: { default: "Updates a Zoho Desk contact." },
	fields: [
		connectionField,
		contactIdField,
		...updateContactTextFields,
		jsonField("contactData", "Contact Data", "{}", "Optional Zoho contact patch payload fields such as cf."),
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
				"contactId",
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
				"contactData"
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
	function: async ({ cognigy, config }: IUpdateContactParams) => {
		await executeZohoRequest(cognigy, config, () => ({
			method: "PATCH",
			path: `/contacts/${encodeURIComponent(requiredText(config.contactId, "Contact ID"))}`,
			data: buildContactPayload(config, config.contactData, "Contact Data", false)
		}));
	}
});
