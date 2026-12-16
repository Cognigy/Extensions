import { createNodeDescriptor } from "@cognigy/extension-tools";
import { lockedMiniNodeConstraints, miniNodeAppearance } from "../../helpers/nodeFields";

export const onFoundTicket = createNodeDescriptor({
	type: "onFoundTicket",
	parentType: "getTicket",
	defaultLabel: {
		default: "On Found"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});
