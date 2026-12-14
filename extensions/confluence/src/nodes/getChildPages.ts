import { malformed } from "../client";
import { type PageItem, pageListing } from "./pageListing";

interface Child extends PageItem {
	type: string;
	spaceId?: string;
}

export const getChildPagesNode = pageListing<Child>({
	type: "getChildPages",
	name: "Get Child Pages",
	key: "confluence.childPages",
	route: "direct-children",
	description: "List only the pages directly below this page.",
	include(item) {
		if (typeof item.type !== "string" || !item.type.trim())
			malformed("Missing child content type.");
		return item.type.toLowerCase() === "page";
	},
	metadata(item, parentId, origin) {
		if (
			!/^\d+$/.test(item.id) ||
			(item.spaceId != null && typeof item.spaceId !== "string")
		)
			malformed("Invalid child page or space ID.");
		return {
			id: item.id,
			type: "page",
			title: item.title,
			status: item.status,
			parentId,
			spaceId: item.spaceId,
			webLink: `${origin}/wiki/pages/viewpage.action?pageId=${item.id}`,
		};
	},
});
