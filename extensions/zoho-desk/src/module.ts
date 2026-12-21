import { createExtension } from "@cognigy/extension-tools";

import { zohoDeskOAuthConnection } from "./connections/zohoDeskOAuthConnection";
import { zohoDeskKnowledgeConnector } from "./knowledge-connectors/zohoDeskKnowledgeConnector";
import { listTicketAttachmentsNode } from "./nodes/attachments/listTicketAttachments";
import { uploadTicketAttachmentNode } from "./nodes/attachments/uploadTicketAttachment";
import { createContactNode } from "./nodes/contacts/createContact";
import { getContactNode } from "./nodes/contacts/getContact";
import { listContactsNode } from "./nodes/contacts/listContacts";
import { listTicketsByContactNode } from "./nodes/contacts/listTicketsByContact";
import { updateContactNode } from "./nodes/contacts/updateContact";
import { listAgentsNode } from "./nodes/discovery/listAgents";
import { listDepartmentsNode } from "./nodes/discovery/listDepartments";
import { listMailReplyAddressesNode } from "./nodes/discovery/listMailReplyAddresses";
import { getResolutionHistoryNode } from "./nodes/resolution/getResolutionHistory";
import { getTicketResolutionNode } from "./nodes/resolution/getTicketResolution";
import { updateTicketResolutionNode } from "./nodes/resolution/updateTicketResolution";
import { addTagToTicketNode } from "./nodes/tags/addTagToTicket";
import { listTagsInTicketNode } from "./nodes/tags/listTagsInTicket";
import { listTicketTagsNode } from "./nodes/tags/listTicketTags";
import { removeTagFromTicketNode } from "./nodes/tags/removeTagFromTicket";
import { replaceTicketTagsNode } from "./nodes/tags/replaceTicketTags";
import { searchTagsNode } from "./nodes/tags/searchTags";
import { addTicketCommentNode } from "./nodes/tickets/addTicketComment";
import { createTicketNode } from "./nodes/tickets/createTicket";
import { filterTicketsNode } from "./nodes/tickets/filterTickets";
import { getTicketNode } from "./nodes/tickets/getTicket";
import { listTicketCommentsNode } from "./nodes/tickets/listTicketComments";
import { listTicketConversationsNode } from "./nodes/tickets/listTicketConversations";
import { listTicketThreadsNode } from "./nodes/tickets/listTicketThreads";
import { onErrorTicket } from "./nodes/tickets/onErrorTicket";
import { onErrorTicketsByFilter } from "./nodes/tickets/onErrorTicketsByFilter";
import { onFoundTicket } from "./nodes/tickets/onFoundTicket";
import { onFoundTicketByFilter } from "./nodes/tickets/onFoundTicketByFilter";
import { onNotFoundTicket } from "./nodes/tickets/onNotFoundTicket";
import { onNotFoundTicketsByFilter } from "./nodes/tickets/onNotFoundTicketsByFilter";
import { replyToTicketNode } from "./nodes/tickets/replyToTicket";
import { updateTicketNode } from "./nodes/tickets/updateTicket";

export default createExtension({
	nodes: [
		createTicketNode,

		getTicketNode,
		onFoundTicket,
		onNotFoundTicket,
		onErrorTicket,

		updateTicketNode,

		filterTicketsNode,
		onFoundTicketByFilter,
		onNotFoundTicketsByFilter,
		onErrorTicketsByFilter,

		replyToTicketNode,

		listDepartmentsNode,
		listAgentsNode,
		listMailReplyAddressesNode,

		listTicketThreadsNode,
		listTicketConversationsNode,
		listTicketCommentsNode,
		addTicketCommentNode,

		listTicketAttachmentsNode,
		uploadTicketAttachmentNode,

		searchTagsNode,
		listTicketTagsNode,
		listTagsInTicketNode,
		addTagToTicketNode,
		removeTagFromTicketNode,
		replaceTicketTagsNode,

		getContactNode,
		listContactsNode,
		createContactNode,
		updateContactNode,
		listTicketsByContactNode,

		getTicketResolutionNode,
		getResolutionHistoryNode,
		updateTicketResolutionNode
	],

	connections: [
		zohoDeskOAuthConnection
	],

	knowledge: [
		zohoDeskKnowledgeConnector
	],

	options: {
		label: "Zoho Desk"
	}
});
