// Visible ASCII only. Without this check, CR, LF, NUL and characters above U+00FF in the key are silently dropped by
// axios 1.20 and later (the request then goes out with a different key and ends in a 401) and rejected by Node with
// an error message by older axios versions. A blank would make the default API key locator of the Camunda webhook,
// =split(request.headers.authorization, " ")[2], cut the key at the blank.
const VISIBLE_ASCII = /^[\x21-\x7e]+$/;

/**
 * Returns the API key of the Camunda Connection without leading and trailing whitespace, or throws if it is missing or
 * can't be sent as it is. The messages don't contain the key.
 */
export const cleanApiKey = (apiKey: unknown): string => {
	// The Node config is not type-checked at runtime, so a value can be missing or no string.
	const cleanKey = typeof apiKey === "string" ? apiKey.trim() : "";
	if (!cleanKey) {
		throw new Error("The apiKey of the Camunda Connection is missing");
	}
	if (!VISIBLE_ASCII.test(cleanKey)) {
		throw new Error("The apiKey of the Camunda Connection may only contain visible ASCII characters, without spaces. Enter the key without \"Bearer\"");
	}

	return cleanKey;
};
