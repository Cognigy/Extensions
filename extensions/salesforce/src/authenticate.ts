import axios, { AxiosRequestConfig, AxiosResponse } from "axios";

interface IConnection {
    oauthConnection: {
        consumerKey: string;
        consumerSecret: string;
        instanceUrl: string;
    };
}

export interface ISalesforceQueryResult {
    totalSize?: number;
    done?: boolean;
    records: any[];
    nextRecordsUrl?: string;
}

export interface ISalesforceClient {
    accessToken: string;
    instanceUrl: string;
    apiVersion: string;
    request: (config: AxiosRequestConfig) => Promise<AxiosResponse>;
    query: (soql: string, options?: { autoFetch?: boolean; maxFetch?: number }) => Promise<ISalesforceQueryResult>;
    sobject: (entityType: string) => {
        create: (record: any) => Promise<any>;
        retrieve: (id: string) => Promise<any>;
        update: (record: any) => Promise<any>;
        destroy: (id: string) => Promise<any>;
    };
}

/**
 * Turns a failed token request into a message that says why, using Salesforce's own
 * `error` and `error_description`. A bare "Request failed with status code 400" tells
 * nobody whether the Instance URL, the Connected App or the key and secret is wrong.
 * The key and secret are never included.
 */
export const describeAuthenticationError = (error: unknown, instanceUrl: string): string => {
    const err = error as { response?: { status?: number; data?: any }; message?: string; code?: string };
    const status = err?.response?.status;
    const data = err?.response?.data;
    let detail: string;
    if (data && typeof data === "object" && (data.error || data.error_description)) {
        detail = [data.error, data.error_description].filter(Boolean).join(": ");
    } else if (typeof data === "string" && data.trim()) {
        detail = data.replace(/\s+/g, " ").trim().slice(0, 300);
    } else {
        detail = err?.message ?? String(error);
    }
    const where = status ? `HTTP ${status}` : (err?.code ?? "no response");
    return `Salesforce authentication failed (${where}) at ${instanceUrl}/services/oauth2/token: ${detail}. ` +
        "Check that the Instance URL is your My Domain URL without a trailing slash (https://<domain>.my.salesforce.com), " +
        "that the Connected App has Client Credentials Flow enabled with a Run As user, and that the consumer key and secret are correct.";
};

/**
 * Turns whatever was pasted as the Instance URL into the My Domain origin that the
 * token endpoint needs. People copy the URL from the browser, so it often carries the
 * Setup domain (my.salesforce-setup.com), the Lightning domain (lightning.force.com),
 * a path or a trailing slash. All of those are fixed here. A Cognigy URL (for example
 * an Endpoint URL entered by mistake) is rejected with a clear message.
 */
export const normalizeInstanceUrl = (raw: string): string => {
    let value = String(raw ?? "").trim();
    if (!value) throw new Error("The Salesforce Instance URL is empty. Use your My Domain URL, e.g. https://<domain>.my.salesforce.com");
    if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
    let host: string;
    try {
        host = new URL(value).hostname.toLowerCase();
    } catch {
        throw new Error(`The Salesforce Instance URL "${raw}" is not a valid URL. Use your My Domain URL, e.g. https://<domain>.my.salesforce.com`);
    }
    if (/(^|\.)(cognigy\.(ai|cloud|com)|nicecxone\.com|niceincontact\.com)$/.test(host)) {
        throw new Error(`The Instance URL "${raw}" is a Cognigy or CXone address, not Salesforce. Use your Salesforce My Domain URL, e.g. https://<domain>.my.salesforce.com (Salesforce Setup > My Domain). The Connected App Callback URL is not used by this extension.`);
    }
    host = host
        .replace(/\.my\.salesforce-setup\.com$/, ".my.salesforce.com")
        .replace(/\.sandbox\.lightning\.force\.com$/, ".sandbox.my.salesforce.com")
        .replace(/\.develop\.lightning\.force\.com$/, ".develop.my.salesforce.com")
        .replace(/\.lightning\.force\.com$/, ".my.salesforce.com");
    return `https://${host}`;
};

export const authenticate = async (oauthConnection: IConnection["oauthConnection"], apiVersion: string = "62.0"): Promise<ISalesforceClient> => {

    const { consumerKey, consumerSecret } = oauthConnection;
    const instanceUrl = normalizeInstanceUrl(oauthConnection.instanceUrl);

    const salesforceAPIVersion: string = apiVersion !== "62.0" ? apiVersion : "62.0";

    const data = `grant_type=client_credentials&client_id=${encodeURIComponent(consumerKey)}&client_secret=${encodeURIComponent(consumerSecret)}`;

    let authResponse;
    try {
        authResponse = await axios.post(`${instanceUrl}/services/oauth2/token`, data, {
            headers: {
                "Content-Type": "application/x-www-form-urlencoded"
            }
        });
    } catch (error) {
        throw new Error(describeAuthenticationError(error, instanceUrl));
    }

    const accessToken = authResponse?.data?.access_token;

    if (!accessToken) {
        throw new Error("Salesforce authentication failed: missing access token.");
    }

    const http = axios.create({
        baseURL: instanceUrl,
        headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json"
        }
    });

    const request = (config: AxiosRequestConfig) => http.request(config);

    const query = async (soql: string, options?: { autoFetch?: boolean; maxFetch?: number }): Promise<ISalesforceQueryResult> => {
        const autoFetch = Boolean(options?.autoFetch);
        const maxFetch = Number(options?.maxFetch ?? 0);
        let fetchCount = 0;

        const runQuery = async (url: string, params?: Record<string, string>) => {
            fetchCount += 1;
            const response = await http.get(url, params ? { params } : undefined);
            return response.data;
        };

        const firstResponse = await runQuery(`/services/data/v${salesforceAPIVersion}/query`, { q: soql });
        let records: any[] = firstResponse?.records ?? [];
        let done = Boolean(firstResponse?.done);
        let nextRecordsUrl: string | undefined = firstResponse?.nextRecordsUrl;
        let totalSize: number | undefined = firstResponse?.totalSize ?? records.length;

        if (autoFetch) {
            while (!done && nextRecordsUrl && (maxFetch <= 0 || fetchCount < maxFetch)) {
                const nextResponse = await runQuery(nextRecordsUrl);
                records = records.concat(nextResponse?.records ?? []);
                done = Boolean(nextResponse?.done);
                nextRecordsUrl = nextResponse?.nextRecordsUrl;
                totalSize = nextResponse?.totalSize ?? totalSize;
            }
        }

        return {
            ...firstResponse,
            records,
            done,
            nextRecordsUrl,
            totalSize
        };
    };

    const sobject = (entityType: string) => {
        const encodedType = encodeURIComponent(entityType);

        return {
            create: async (record: any) => {
                const response = await http.post(`/services/data/v${salesforceAPIVersion}/sobjects/${encodedType}/`, record);
                return response.data;
            },
            retrieve: async (id: string) => {
                const response = await http.get(`/services/data/v${salesforceAPIVersion}/sobjects/${encodedType}/${encodeURIComponent(id)}`);
                return response.data;
            },
            update: async (record: any) => {
                const { Id, id, ...rest } = record || {};
                const recordId = Id || id;

                if (!recordId) {
                    throw new Error("Salesforce update requires a record Id.");
                }

                await http.patch(`/services/data/v${salesforceAPIVersion}/sobjects/${encodedType}/${encodeURIComponent(recordId)}`, rest);
                return { id: recordId, success: true, errors: [] };
            },
            destroy: async (id: string) => {
                await http.delete(`/services/data/v${salesforceAPIVersion}/sobjects/${encodedType}/${encodeURIComponent(id)}`);
                return { id, success: true, errors: [] };
            }
        };
    };

    return {
        accessToken,
        instanceUrl,
        apiVersion: salesforceAPIVersion,
        request,
        query,
        sobject
    };
};