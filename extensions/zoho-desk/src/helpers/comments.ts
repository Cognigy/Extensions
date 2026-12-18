import { optionalBooleanParam } from "./query";
import { optionalText } from "./validation";
import { ZohoValidationError } from "./zohoErrors";

export type CommentAuthorType = "agent" | "customer" | "both";

export const getCommentTimestamp = (comment: any): number => {
	const timestamp = optionalText(
		comment && (
			comment.createdTime ||
			comment.commentTime ||
			comment.commentedTime ||
			comment.createdAt ||
			comment.modifiedTime
		)
	);
	const parsedTimestamp = timestamp ? Date.parse(timestamp) : 0;

	return Number.isNaN(parsedTimestamp) ? 0 : parsedTimestamp;
};

const getNestedText = (value: any, path: string[]): string | undefined => {
	let cursor = value;

	for (const segment of path) {
		if (!cursor || typeof cursor !== "object") {
			return undefined;
		}

		cursor = cursor[segment];
	}

	return optionalText(cursor);
};

const getCommentAuthorType = (comment: any): CommentAuthorType | "unknown" => {
	const candidates = [
		getNestedText(comment, ["author", "type"]),
		getNestedText(comment, ["commenter", "type"]),
		getNestedText(comment, ["commentedBy", "type"]),
		getNestedText(comment, ["createdBy", "type"]),
		getNestedText(comment, ["from", "type"]),
		getNestedText(comment, ["creator", "type"]),
		getNestedText(comment, ["authorType"]),
		getNestedText(comment, ["commenterType"]),
		getNestedText(comment, ["actorType"]),
		getNestedText(comment, ["direction"])
	]
		.filter(Boolean)
		.map(value => String(value).toLowerCase());

	if (candidates.some(value => ["agent", "staff", "support"].includes(value))) {
		return "agent";
	}

	if (candidates.some(value => ["customer", "contact", "enduser", "end_user", "inbound"].includes(value))) {
		return "customer";
	}

	return "unknown";
};

export const parseCommentAuthorType = (value: unknown): CommentAuthorType => {
	const authorType = optionalText(value) || "both";

	if (authorType === "agent" || authorType === "customer" || authorType === "both") {
		return authorType;
	}

	throw new ZohoValidationError("Comment Author Type must be agent, customer, or both.");
};

export const filterCommentsByAuthorType = (comments: any[], authorType: CommentAuthorType): any[] => {
	if (authorType === "both") {
		return comments;
	}

	return comments.filter(comment => getCommentAuthorType(comment) === authorType);
};

// Offset-based pagination can follow short pages, but not opaque cursors.
// No flag means a full page needs one more request to establish the end.
export const commentContinuation = (response: unknown): boolean | undefined => {
	if (!response || typeof response !== "object" || Array.isArray(response)) {
		return undefined;
	}
	const page = response as Record<string, unknown>;
	if (optionalBooleanParam(page.truncated) || optionalBooleanParam(page.incomplete) ||
		optionalBooleanParam(page.complete) === false || optionalBooleanParam(page.isComplete) === false) {
		throw new ZohoValidationError("Incomplete Zoho Desk comment page.");
	}
	let more: boolean | undefined;
	for (const flag of [page.hasMore, page.hasMoreRecords, page.nextPage]) {
		if (flag == null) {
			continue;
		}
		const value = optionalBooleanParam(flag);
		if (value === undefined || (more !== undefined && more !== value)) {
			throw new ZohoValidationError("Invalid Zoho Desk comment continuation.");
		}
		more = value;
	}
	return more;
};

export const buildCommentsResult = (response: unknown, comments: any[]): unknown => {
	if (response && typeof response === "object" && !Array.isArray(response)) {
		return {
			...(response as Record<string, unknown>),
			data: comments
		};
	}

	return {
		data: comments
	};
};
