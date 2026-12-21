import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import { CommentAuthorType, buildCommentsResult, commentContinuation, filterCommentsByAuthorType, getCommentTimestamp, parseCommentAuthorType } from "../../helpers/comments";
import { readDeskList } from "../../helpers/deskResults";
import { ZOHO_DESK_COLOR, connectionField, selectField, textField, ticketIdField } from "../../helpers/nodeFields";
import { buildQueryParams, rawQueryField } from "../../helpers/query";
import { storageFields, storageSection, storeResult, validateStorage } from "../../helpers/storage";
import { IStorageConfig, IZohoDeskConnection } from "../../helpers/types";
import { integerInRange, requiredText } from "../../helpers/validation";
import { createDeadline, resolveZohoOrganization, serializeZohoError, zohoDeskRequest } from "../../helpers/zohoDeskClient";
import { ZohoValidationError } from "../../helpers/zohoErrors";

interface IListTicketCommentsParams extends INodeFunctionBaseParams {
	config: IStorageConfig & {
		connection: IZohoDeskConnection;
		ticketId: string;
		commentLimit?: string | number;
		pageSize?: string | number;
		commentAuthorType?: CommentAuthorType;
		rawQueryParams?: string | Record<string, unknown>;
	};
}

export const listTicketCommentsNode = createNodeDescriptor({
	type: "listTicketComments",
	defaultLabel: {
		default: "List Ticket Comments"
	},
	summary: {
		default: "Lists ticket comments, newest first. You can filter by author type."
	},
	fields: [
		connectionField,
		ticketIdField,
		textField("commentLimit", "Comment Limit", "Maximum number of comments to return. Enter 0 or leave blank for all comments.", false, "0"),
		selectField("commentAuthorType", "Comment Author Type", "both", [
			{
				label: "both",
				value: "both"
			},
			{
				label: "agent",
				value: "agent"
			},
			{
				label: "customer",
				value: "customer"
			}
		]),
		textField("pageSize", "Page Size", "Number of comments to fetch per Zoho API request.", false, "100"),
		rawQueryField,
		...storageFields("zohoDesk.comments")
	],
	sections: [
		{
			key: "options",
			label: {
				default: "Options"
			},
			defaultCollapsed: false,
			fields: [
				"ticketId",
				"commentLimit",
				"commentAuthorType"
			]
		},
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"pageSize",
				"rawQueryParams"
			]
		},
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "section", key: "options" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: {
		color: ZOHO_DESK_COLOR
	},
	function: async ({ cognigy, config }: IListTicketCommentsParams) => {
		validateStorage(cognigy, config);
		let result: unknown;
		try {
			const ticketId = requiredText(config.ticketId, "Ticket ID");
			const commentLimit = integerInRange(config.commentLimit, "Comment Limit", 0, 0, 5000);
			const pageSize = integerInRange(config.pageSize, "Page Size", 100, 1, 100);
			const authorType = parseCommentAuthorType(config.commentAuthorType);
			const comments: any[] = [];
			const seen = new Set<string>();
			let lastResponse: unknown = { data: [] };
			let from = 0;
			let more: boolean | undefined;
			const deadline = createDeadline();
			const query = buildQueryParams(config.rawQueryParams, {});
			const connection = { ...config.connection, ...await resolveZohoOrganization(config.connection, deadline) };

			do {
				const limit = Math.min(pageSize, 5001 - from);
				lastResponse = await zohoDeskRequest(connection, {
					deadline,
					method: "GET",
					path: `/tickets/${encodeURIComponent(ticketId)}/comments`,
					params: { ...query, from, limit }
				});

				const pageComments = readDeskList(lastResponse);
				const expectedPage = more === true;
				more = commentContinuation(lastResponse);
				if (pageComments.length > limit || (!pageComments.length && (more || expectedPage))) {
					throw new ZohoValidationError("Invalid Zoho Desk comment page.");
				}
				from += pageComments.length;
				if (from > 5000 || (from === 5000 && more)) {
					throw new ZohoValidationError("Too many comments to retrieve in one request.");
				}
				for (const comment of pageComments) {
					if (seen.has(comment.id)) {
						throw new ZohoValidationError("Invalid Zoho Desk comment page.");
					}
					seen.add(comment.id);
				}
				comments.push(...filterCommentsByAuthorType(pageComments, authorType));

				if (more === false || (more === undefined && pageComments.length < limit)) {
					break;
				}
			} while (true);

			const sortedComments = comments
				.sort((left, right) => getCommentTimestamp(right) - getCommentTimestamp(left));
			const limitedComments = commentLimit > 0 ? sortedComments.slice(0, commentLimit) : sortedComments;

			result = buildCommentsResult(lastResponse, limitedComments);
		} catch (error) {
			storeResult(cognigy, config, serializeZohoError(error));
			return;
		}
		storeResult(cognigy, config, result);
	}
});
