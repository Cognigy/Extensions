import { createHash } from "node:crypto";
import type { IKnowledge } from "@cognigy/extension-tools";

// chunkCount may still be the declared count after Cognigy rejects a chunk.
// An unchanged upsert can update the description without replaying the write.
export const INCOMPLETE =
	"[Confluence] Incomplete chunk write. Resync after resolving the error.";

export function planSource(
	source: IKnowledge.UpsertKnowledgeSourceParams,
	previous?: IKnowledge.KnowledgeSource,
) {
	if (!previous) return { source, rebuild: false };
	const rebuild =
		previous.description === INCOMPLETE ||
		(Number.isInteger(previous.chunkCount) &&
			previous.chunkCount !== source.chunkCount);

	// There are two stable hashes for the same content. Switch only to recover
	// a partial source with an otherwise matching hash. Keep the chosen hash
	// on subsequent successful syncs, including label-only changes.
	const normal = source.contentHashOrTimestamp;
	const alternate = createHash("sha256")
		.update(`rebuild:${normal}`)
		.digest("hex");
	const last = previous.contentHashOrTimestamp;
	const useAlternate = rebuild ? last === normal : last === alternate;
	return {
		source: useAlternate
			? { ...source, contentHashOrTimestamp: alternate }
			: source,
		rebuild,
	};
}

export async function markIncomplete(
	api: IKnowledge.KnowledgeApi,
	source: IKnowledge.UpsertKnowledgeSourceParams,
): Promise<boolean> {
	// Keep identifier, count and digest identical. No deletion, chunk retry or
	// fallback to createKnowledgeSource, even if the request times out.
	try {
		await api.upsertKnowledgeSource({ ...source, description: INCOMPLETE });
		return true;
	} catch {
		return false;
	}
}
