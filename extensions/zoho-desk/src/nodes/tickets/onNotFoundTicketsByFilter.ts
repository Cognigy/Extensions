import { createNodeDescriptor } from "@cognigy/extension-tools";
import { lockedMiniNodeConstraints, miniNodeAppearance } from "../../helpers/nodeFields";

export const onNotFoundTicketsByFilter = createNodeDescriptor({
	type: "onNotFoundTicketsByFilter",
	parentType: "filterTickets",
	defaultLabel: {
		default: "On Not Found"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});
