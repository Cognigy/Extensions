import { ConfluenceError } from "../../client";
import { SourceChunkLimitError } from "./chunkLimits";

// Keep separators with the following text until the chunk boundary is fixed.
// Only descend into smaller units when a paragraph, line or word won't fit.
// Iterating over boundaries avoids allocating one string per character.
export function splitSection(
	text: string,
	capacity: number,
	remaining: number,
): string[] {
	const chunks: string[] = [];
	const separators = ["\n\n", "\n", " "];
	function emit(part: string) {
		const value = part.trim();
		if (!value) return;
		if (chunks.length >= remaining) throw new SourceChunkLimitError();
		chunks.push(value);
	}

	function partition(value: string, level: number) {
		if (value.length <= capacity) {
			emit(value);
			return;
		}
		if (level === separators.length) {
			for (let start = 0; start < value.length; ) {
				let end = Math.min(value.length, start + capacity);
				const code = value.charCodeAt(end - 1);
				if (end < value.length && code >= 0xd800 && code <= 0xdbff) end--;
				if (end <= start)
					throw new ConfluenceError(
						"size",
						"Insufficient space for a Unicode character.",
					);
				emit(value.slice(start, end));
				start = end;
			}
			return;
		}

		const delimiter = separators[level];
		let pending = 0;
		let start = 0;
		while (start < value.length) {
			const next = value.indexOf(delimiter, start + 1);
			const end = next < 0 ? value.length : next;
			if (end - pending > capacity || end - start >= capacity) {
				emit(value.slice(pending, start));
				pending = start;
			}
			if (end - start >= capacity) {
				partition(value.slice(start, end), level + 1);
				pending = end;
			}
			start = end;
		}
		emit(value.slice(pending));
	}
	if (!Number.isInteger(capacity) || capacity < 1)
		throw new ConfluenceError("size", "No room for text after the heading.");
	partition(text, 0);
	return chunks;
}
