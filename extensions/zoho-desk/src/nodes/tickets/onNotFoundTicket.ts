import { createNodeDescriptor } from "@cognigy/extension-tools";
import { lockedMiniNodeConstraints, miniNodeAppearance } from "../../helpers/nodeFields";

export const onNotFoundTicket = createNodeDescriptor({
	type: "onNotFoundTicket",
	parentType: "getTicket",
	defaultLabel: {
		default: "On Not Found"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});
