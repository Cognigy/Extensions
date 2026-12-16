import { createNodeDescriptor } from "@cognigy/extension-tools";
import { lockedMiniNodeConstraints, miniNodeAppearance } from "../../helpers/nodeFields";

export const onFoundTicketByFilter = createNodeDescriptor({
	type: "onFoundTicketByFilter",
	parentType: "filterTickets",
	defaultLabel: {
		default: "On Found"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});
