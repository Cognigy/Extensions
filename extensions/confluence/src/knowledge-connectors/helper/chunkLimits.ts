import { ConfluenceError } from "../../client";

export const MAX_SOURCE_CHUNKS = 1000;

export class SourceChunkLimitError extends ConfluenceError {
	constructor() {
		super("size", "Too many chunks in this source.");
	}
}

// Match only explicit chunk-capacity signals. HTTP status alone, generic
// "Error while creating chunk" and rate limiting do not establish a quota.
function quotaReported(error: unknown): boolean {
	if (error == null) return false;
	const { code, message } = error as { code?: unknown; message?: unknown };
	return [code, message, error].some((value) => {
		if (typeof value !== "string") return false;
		const text = value.slice(0, 1000).replace(/[_-]/g, " ").toLowerCase();
		if (
			/\brate limit|per (?:source|second|minute|hour)|chunk (?:length|size)/.test(
				text,
			)
		)
			return false;
		return (
			/\b(?:knowledge )?chunks? (?:quota|limit|capacity) (?:has been |is )?(?:full|reached|exceeded|exhausted)\b/.test(
				text,
			) ||
			/\b(?:maximum (?:number of )?|licensed (?:number of )?)(?:knowledge )?chunks?\b.{0,70}\b(?:exceeded|reached)\b/.test(
				text,
			) ||
			/\b(?:reached|exceeded|exhausted)\b.{0,55}\b(?:knowledge )?chunks?\b.{0,20}\b(?:limit|quota|capacity)\b/.test(
				text,
			)
		);
	});
}

export class ChunkReport {
	prepared = 0;
	unchanged = 0;
	acknowledged = 0;
	rejected = 0;
	private quota = false;

	writeFailed(error: unknown, chunk: boolean) {
		if (chunk) this.rejected++;
		if (quotaReported(error)) this.quota = true;
	}

	summary(): string {
		if (!this.rejected && !this.quota) return "";
		const advice = this.quota
			? "Cognigy reported a chunk quota limit. Check organization capacity in Admin Center before resyncing."
			: "Check Knowledge Chunks in Admin Center and the failed source before resyncing. A write failure alone does not confirm a full quota.";
		return (
			" " +
			advice +
			" " +
			`Chunks: ${this.prepared} prepared, ${this.unchanged} unchanged, ${this.acknowledged} writes acknowledged, ${this.rejected} writes rejected.`
		);
	}
}
