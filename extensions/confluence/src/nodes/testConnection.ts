import { asError, type Category } from "../client";
import { flowNode } from "./common";

type Check = {
	success: boolean;
	httpStatus: number | null;
	errorCategory?: Category;
	visibleResult?: boolean;
};
export const testConnectionNode = flowNode({
	type: "testConnection",
	name: "Test Connection",
	key: "confluence.connectionTest",
	fields: [],
	async run(client, _config, report) {
		async function check(path: string, user = false): Promise<Check> {
			try {
				const { data, status } = await client.get<{
					type?: string;
					accountId?: string;
					results?: unknown[];
				}>(path, user ? undefined : new URLSearchParams({ limit: "1" }));
				if (user) {
					if (data?.type === "anonymous" || !data?.accountId)
						return {
							success: false,
							httpStatus: status,
							errorCategory: "authentication",
						};
					return { success: true, httpStatus: status };
				}
				if (!Array.isArray(data?.results))
					return {
						success: false,
						httpStatus: status,
						errorCategory: "invalid_response",
					};
				return {
					success: true,
					httpStatus: status,
					visibleResult: data.results.length > 0,
				};
			} catch (error) {
				const failure = asError(error);
				return {
					success: false,
					httpStatus: failure.httpStatus ?? null,
					errorCategory: failure.category,
				};
			}
		}
		// An inaccessible profile endpoint does not imply inaccessible space/page APIs.
		const checks = {
			currentUser: await check("/wiki/rest/api/user/current", true),
			spaces: await check("/wiki/api/v2/spaces"),
			pages: await check("/wiki/api/v2/pages"),
		};
		const failed = Object.values(checks).find((c) => !c.success);
		report.success = !failed;
		report.resultCount = Object.values(checks).filter((c) => c.success).length;
		if (failed) {
			report.errorCategory = failed.errorCategory;
			report.httpStatus = failed.httpStatus;
		}
		return {
			success: !failed,
			gatewayUsed: client.gateway,
			authenticated: checks.currentUser.success
				? true
				: checks.currentUser.errorCategory === "authentication"
					? false
					: null,
			checks,
		};
	},
});
