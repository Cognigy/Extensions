import { INodeFunctionBaseParams, createNodeDescriptor } from "@cognigy/extension-tools";
import FormData from "form-data";
import { IFileDownloadConfig, decodeBase64File, getUrlFile, ticketAttachmentPath } from "../../helpers/attachments";
import { requireDeskRecord } from "../../helpers/deskResults";
import { pruneEmpty } from "../../helpers/json";
import { ZOHO_DESK_COLOR, booleanSelectField, connectionField, jsonField, selectField, textField, ticketIdField } from "../../helpers/nodeFields";
import { optionalBooleanParam } from "../../helpers/query";
import { storageFields, storageSection, storeResult, validateStorage } from "../../helpers/storage";
import { IStorageConfig } from "../../helpers/types";
import { optionalText, requiredText } from "../../helpers/validation";
import { createDeadline, serializeZohoError, zohoDeskRequest } from "../../helpers/zohoDeskClient";
import { ZohoValidationError } from "../../helpers/zohoErrors";

interface IUploadTicketAttachmentConfig extends IStorageConfig, IFileDownloadConfig {
	ticketId: string;
	sourceType: "url" | "base64";
	base64Content?: string;
	fileName: string;
	mimeType?: string;
	isPublic?: string;
}

interface IUploadTicketAttachmentParams extends INodeFunctionBaseParams {
	config: IUploadTicketAttachmentConfig;
}

export const uploadTicketAttachmentNode = createNodeDescriptor({
	type: "uploadTicketAttachment",
	defaultLabel: {
		default: "Upload Ticket Attachment"
	},
	summary: {
		default: "Attaches a file from a URL or Base64 data to a Zoho Desk ticket."
	},
	fields: [
		connectionField,
		ticketIdField,
		selectField("sourceType", "Source Type", "url", [
			{
				label: "URL",
				value: "url"
			},
			{
				label: "Base64",
				value: "base64"
			}
		], "Choose URL to download a file or Base64 to supply the file contents."),
		textField("fileUrl", "File URL", "HTTPS URL on a download origin approved in the Zoho Desk connection.", false, undefined, {
			key: "sourceType",
			value: "url"
		}),
		{
			key: "fileUrlHeadersOrigin",
			label: { default: "File URL Headers Origin" },
			type: "text",
			description: { default: "Required with custom headers. Fixed HTTPS origin, for example https://files.example.org." },
			condition: { key: "sourceType", value: "url" }
		},
		{
			...jsonField("fileUrlHeaders", "File URL Headers", "{}", "Optional Authorization, Accept or X- headers for this provider only. Never include Zoho credentials."),
			condition: { key: "sourceType", value: "url" }
		},
		textField("base64Content", "Base64 Content", "Enter Base64 data or a data URL. Maximum file size is 20 MiB.", false, undefined, {
			key: "sourceType",
			value: "base64"
		}),
		textField("fileName", "File Name", "File name sent to Zoho Desk.", true),
		textField("mimeType", "MIME Type", "Optional content type sent with the file.", false, "application/octet-stream"),
		booleanSelectField("isPublic", "Is Public", "", "Whether the attachment should be public or private."),
		...storageFields("zohoDesk.attachment")
	],
	sections: [
		{
			key: "source",
			label: {
				default: "Source"
			},
			defaultCollapsed: false,
			fields: [
				"sourceType",
				"fileUrl",
				"base64Content",
				"fileName",
				"mimeType"
			]
		},
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"fileUrlHeadersOrigin",
				"fileUrlHeaders",
				"isPublic"
			]
		},
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "ticketId" },
		{ type: "section", key: "source" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: {
		color: ZOHO_DESK_COLOR
	},
	function: async ({ cognigy, config }: IUploadTicketAttachmentParams) => {
		validateStorage(cognigy, config);
		const deadline = createDeadline();
		let result: unknown;
		try {
			const path = ticketAttachmentPath(config.ticketId);
			const fileName = requiredText(config.fileName, "File Name");
			const mimeType = optionalText(config.mimeType) || "application/octet-stream";
			const isPublic = optionalBooleanParam(config.isPublic);
			if (config.sourceType !== "url" && config.sourceType !== "base64") {
				throw new ZohoValidationError("Source Type must be URL or Base64.");
			}
			if (/[\p{Cc}"/\\]/u.test(fileName) || fileName === "." || fileName === ".." || /\p{Cc}/u.test(mimeType)) {
				throw new ZohoValidationError("Use a plain file name and a single-line MIME type.");
			}

			const fileBuffer = config.sourceType === "base64"
				? decodeBase64File(config.base64Content)
				: await getUrlFile(config, fileName, mimeType, deadline);
			const form = new FormData();

			form.append("file", fileBuffer, {
				filename: fileName,
				contentType: mimeType
			});

			result = await zohoDeskRequest(config.connection, {
				method: "POST",
				path,
				params: pruneEmpty({ isPublic }),
				deadline,
				data: form,
				headers: form.getHeaders() as Record<string, string>
			});
			requireDeskRecord(result, true);
		} catch (error) {
			storeResult(cognigy, config, serializeZohoError(error));
			return;
		}
		storeResult(cognigy, config, result, true);
	}
});
