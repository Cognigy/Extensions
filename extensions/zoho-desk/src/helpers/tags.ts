import { parseJsonStringArray } from "./json";
import { ZohoValidationError } from "./zohoErrors";

export const requiredTags = (value: unknown): string[] => {
	const tags = parseJsonStringArray(value, "Tags");

	if (tags.length === 0) {
		throw new ZohoValidationError("Tags must contain at least one tag name.");
	}

	return tags;
};
