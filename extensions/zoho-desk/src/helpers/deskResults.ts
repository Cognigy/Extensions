import { ZohoServiceError } from "./zohoErrors";

// Inspect only Desk's envelope and result rows. Ticket status and custom fields
// can legitimately contain values such as "Failed" or a field named "error".
const hasErrorFlag = (value: any): boolean => {
	if (!value || typeof value !== "object") {
		return false;
	}
	const errors = Array.isArray(value.errors) ? value.errors.length : value.errors;
	const failedEnvelope = !value.id && typeof value.status === "string" && /^(error|failed|failure)$/i.test(value.status);
	return Boolean(value.error || value.errorCode || value.errorMessage || errors ||
		value.success === false || value.success === "false" || value.isError === true || value.isError === "true" ||
		failedEnvelope);
};

export const hasDeskResponseError = (body: any): boolean => {
	const data = Array.isArray(body) ? body : body?.data;
	const incomplete = [body?.truncated, body?.incomplete].some(flag => flag === true || flag === "true") ||
		[body?.complete, body?.isComplete].some(flag => flag === false || flag === "false");
	return incomplete || hasErrorFlag(body) || (Array.isArray(data) ? data.some(hasErrorFlag) : hasErrorFlag(data));
};

export const receiptIdentifier = (field: unknown): string | number | undefined => {
	if (typeof field === "number" && Number.isSafeInteger(field) && field > 0) {
		return field;
	}
	if (typeof field === "string" && field.length <= 256 && field.trim()) {
		return field.trim();
	}
	return undefined;
};

// A reply or comment has its own ID. Only a ticket update echoes the requested ticket ID.
export const requireTicketReceipt = (value: any, expectedTicketId?: string): void => {
	if (value === null) {
		return; // 204 No Content
	}
	const id = receiptIdentifier(value?.id);
	const ticketOnly = expectedTicketId !== undefined && receiptIdentifier(value?.ticketNumber) !== undefined &&
		(value?.id == null || (typeof value.id === "string" && !value.id.trim()));
	if (!ticketOnly && (id === undefined || (expectedTicketId !== undefined && String(id) !== expectedTicketId))) {
		throw new ZohoServiceError("desk", "Zoho Desk did not confirm the write. Check the result before retrying.", { unconfirmed: true });
	}
};

// A 2xx envelope alone does not establish that a ticket or upload exists.
export const requireDeskRecord = (value: any, write = false, expectedId?: string): void => {
	if (!value || Array.isArray(value) || typeof value.id !== "string" || !value.id.trim() ||
		(expectedId !== undefined && value.id !== expectedId) || hasErrorFlag(value)) {
		throw new ZohoServiceError("desk", write ?
			"Zoho Desk did not confirm the write. Check the result before retrying." :
			"Invalid Zoho Desk record.", { unconfirmed: write });
	}
};

export const readDeskList = (value: any): any[] => {
	if (value === null) {
		return []; // No Content
	}
	const entries = Array.isArray(value) ? value : value?.data;
	if (hasErrorFlag(value) || !Array.isArray(entries) ||
		(!entries.length && [value?.hasMore, value?.hasMoreRecords, value?.nextPage].some(flag =>
			flag != null && flag !== false && flag !== "false"))) {
		throw new ZohoServiceError("desk", "Invalid Zoho Desk list response.");
	}
	entries.forEach(entry => requireDeskRecord(entry));
	return entries;
};
