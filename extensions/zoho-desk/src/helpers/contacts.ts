import { parseJsonObject, pruneEmpty } from "./json";
import { textField } from "./nodeFields";
import { optionalText, requiredText } from "./validation";
import { ZohoValidationError } from "./zohoErrors";

export interface IContactFields {
	firstName?: string;
	lastName?: string;
	email?: string;
	phone?: string;
	mobile?: string;
	secondaryEmail?: string;
	title?: string;
	type?: string;
	ownerId?: string;
	accountId?: string;
	language?: string;
	city?: string;
	state?: string;
	country?: string;
	street?: string;
	zip?: string;
	description?: string;
	facebook?: string;
	twitter?: string;
}

const optionalContactTextFields = [
	textField("firstName", "First Name"),
	textField("email", "Email"),
	textField("phone", "Phone"),
	textField("mobile", "Mobile"),
	textField("secondaryEmail", "Secondary Email"),
	textField("title", "Title"),
	textField("type", "Type"),
	textField("ownerId", "Owner ID"),
	textField("accountId", "Account ID"),
	textField("language", "Language"),
	textField("city", "City"),
	textField("state", "State"),
	textField("country", "Country"),
	textField("street", "Street"),
	textField("zip", "ZIP"),
	textField("description", "Description"),
	textField("facebook", "Facebook"),
	textField("twitter", "Twitter")
];
export const createContactTextFields = [
	textField("firstName", "First Name"),
	textField("lastName", "Last Name", undefined, true),
	...optionalContactTextFields.slice(1)
];
export const updateContactTextFields = [
	textField("firstName", "First Name"),
	textField("lastName", "Last Name"),
	...optionalContactTextFields.slice(1)
];

const commonContactPayload = (config: IContactFields): Record<string, unknown> => pruneEmpty({
	firstName: optionalText(config.firstName),
	lastName: optionalText(config.lastName),
	email: optionalText(config.email),
	phone: optionalText(config.phone),
	mobile: optionalText(config.mobile),
	secondaryEmail: optionalText(config.secondaryEmail),
	title: optionalText(config.title),
	type: optionalText(config.type),
	ownerId: optionalText(config.ownerId),
	accountId: optionalText(config.accountId),
	language: optionalText(config.language),
	city: optionalText(config.city),
	state: optionalText(config.state),
	country: optionalText(config.country),
	street: optionalText(config.street),
	zip: optionalText(config.zip),
	description: optionalText(config.description),
	facebook: optionalText(config.facebook),
	twitter: optionalText(config.twitter)
});

export const buildContactPayload = (
	config: IContactFields,
	jsonValue: unknown,
	jsonFieldName: string,
	requireLastName: boolean
): Record<string, unknown> => {
	const payload = {
		...parseJsonObject(jsonValue, jsonFieldName),
		...commonContactPayload(config)
	};

	if (requireLastName) {
		payload.lastName = requiredText(config.lastName || payload.lastName, "Last Name");
	}

	if (Object.keys(payload).length === 0) {
		throw new ZohoValidationError(`${jsonFieldName} or at least one contact field is required.`);
	}

	return payload;
};
