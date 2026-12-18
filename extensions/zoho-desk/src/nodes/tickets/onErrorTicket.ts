import { createNodeDescriptor } from "@cognigy/extension-tools";
import { lockedMiniNodeConstraints, miniNodeAppearance } from "../../helpers/nodeFields";

export const onErrorTicket = createNodeDescriptor({
	type: "onErrorTicket",
	parentType: "getTicket",
	defaultLabel: {
		default: "On Error"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});
