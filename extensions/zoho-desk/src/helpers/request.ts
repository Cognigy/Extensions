import { INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { storeResult, validateStorage } from "./storage";
import { IStorageConfig, IZohoDeskConnection } from "./types";
import { IZohoRequestOptions, serializeZohoError, zohoDeskRequest } from "./zohoDeskClient";

export interface IZohoRequestConfig extends IStorageConfig {
	connection: IZohoDeskConnection;
}

// Defer request construction until the configured destination has been validated.
export const executeZohoRequest = async (
	cognigy: INodeFunctionBaseParams["cognigy"],
	config: IZohoRequestConfig,
	buildRequest: () => IZohoRequestOptions,
	validateResponse?: (result: unknown) => void
): Promise<void> => {
	validateStorage(cognigy, config);
	let write = false;
	let result: unknown;
	try {
		const request = buildRequest();
		write = request.method.toUpperCase() !== "GET";
		result = await zohoDeskRequest(config.connection, request);
		validateResponse?.(result);
	} catch (error) {
		storeResult(cognigy, config, serializeZohoError(error));
		return;
	}
	storeResult(cognigy, config, result, write);
};
