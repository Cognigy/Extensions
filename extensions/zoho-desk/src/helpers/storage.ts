import { IStorageConfig } from "./types";
import { receiptIdentifier } from "./deskResults";

export const storageFields = (defaultKey: string): any[] => [
	{
		key: "storeLocation",
		type: "select",
		label: {
			default: "Where to Store the Result"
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
			default: "Input Key"
		},
		defaultValue: defaultKey,
		condition: {
			key: "storeLocation",
			value: "input"
		}
	},
	{
		key: "contextKey",
		type: "cognigyText",
		label: {
			default: "Context Key"
		},
		defaultValue: defaultKey,
		condition: {
			key: "storeLocation",
			value: "context"
		}
	}
];

export const storageSection = {
	key: "storage",
	label: {
		default: "Storage Option"
	},
	defaultCollapsed: true,
	fields: [
		"storeLocation",
		"inputKey",
		"contextKey"
	]
};

const reserved = new Set(["__proto__", "prototype", "constructor"]);
const record = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);
const own = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

const storageTarget = (cognigy: any, config: IStorageConfig) => {
	const context = config.storeLocation === "context";
	const rawKey = context ? config.contextKey : config.inputKey;
	const key = rawKey == null ? "zohoDesk" : rawKey;
	if (typeof key !== "string" || Buffer.byteLength(key) > 1024 ||
		(config.storeLocation != null && !context && config.storeLocation !== "input")) {
		throw new Error("Invalid Zoho Desk storage configuration.");
	}
	const segments = key.split(".").map(segment => segment.trim());
	if (segments.length > 32 || segments.some(segment =>
		!segment || reserved.has(segment) || /[\[\]\u0000-\u001f]/.test(segment))) {
		throw new Error("Invalid Zoho Desk storage path.");
	}
	const target = context ? cognigy.context : cognigy.input;
	if (!record(target) || typeof cognigy.api?.[context ? "addToContext" : "addToInput"] !== "function") {
		throw new Error("Zoho Desk storage target is unavailable.");
	}
	let cursor = target;
	for (const segment of segments.slice(0, -1)) {
		if (!own(cursor, segment)) {
			break;
		}
		const item = cursor[segment];
		if (!record(item)) {
			throw new Error("Zoho Desk storage path conflicts with an existing value.");
		}
		cursor = item;
	}
	return { context, target, segments, key: segments.join(".") };
};

export const validateStorage = (cognigy: any, config: IStorageConfig): void => {
	storageTarget(cognigy, config);
};

export const prepareResult = (value: unknown, write: boolean): any => {
	const result = value ?? null;
	if (Buffer.byteLength(JSON.stringify(result), "utf8") <= 60 * 1024) {
		return result;
	}
	if (!write) {
		return { error: { errorCode: "RESULT_TOO_LARGE", message: "Zoho Desk result exceeds 60 KiB. Reduce the page size or request fewer fields." } };
	}
	const receipt: Record<string, unknown> = { compact: true, success: true };
	if (record(result)) {
		for (const key of ["id", "ticketNumber"]) {
			const field = receiptIdentifier(result[key]);
			if (field !== undefined) {
				receipt[key] = field;
			}
		}
	}
	return receipt.id !== undefined || receipt.ticketNumber !== undefined ? receipt : {
		unconfirmed: true,
		error: { errorCode: "RESULT_TOO_LARGE", message: "Write returned a large response without a receipt. Check Zoho Desk before retrying." }
	};
};

export const storeResult = (cognigy: any, config: IStorageConfig, value: unknown, write = false): void => {
	const { context, target, segments, key } = storageTarget(cognigy, config);
	const result = prepareResult(value, write);
	try {
		if (context) {
			cognigy.api.addToContext(key, result, "simple");
		} else {
			cognigy.api.addToInput(key, result);
		}
		// The SDK can defer persistence until the end of the turn.
		let cursor = target;
		const last = segments.pop() as string;
		for (const segment of segments) {
			if (!own(cursor, segment)) {
				cursor[segment] = {};
			}
			cursor = cursor[segment] as Record<string, unknown>;
		}
		cursor[last] = result;
	} catch {
		throw new Error(write ? "Zoho Desk write succeeded but storage failed. Check Zoho Desk before retrying." :
			"Could not store Zoho Desk result.");
	}
};
