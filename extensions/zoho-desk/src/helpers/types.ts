export interface IZohoDeskConnection {
	clientId: string;
	clientSecret: string;
	refreshToken: string;
	dataCenter?: string;
	orgId?: string;
	allowedDownloadOrigins?: string;
	accountsBaseUrl?: string;
	apiBaseUrl?: string;
	requestTimeoutMs?: string | number;
}

export interface INormalizedZohoDeskConnection {
	clientId: string;
	clientSecret: string;
	refreshToken: string;
	orgId?: string;
	allowedDownloadOrigins?: string;
	dataCenter: string;
	accountsBaseUrl: string;
	apiBaseUrl: string;
	requestTimeoutMs: number;
}

export interface IStorageConfig {
	storeLocation: "input" | "context";
	inputKey: string;
	contextKey: string;
}
