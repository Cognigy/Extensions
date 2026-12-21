const decodeHtmlEntity = (entity: string): string => {
	const namedEntities: Record<string, string> = {
		amp: "&",
		apos: "'",
		gt: ">",
		lt: "<",
		nbsp: " ",
		quot: "\""
	};
	const numericMatch = entity.match(/^#(x[a-f0-9]+|\d+)$/i);

	if (numericMatch) {
		const rawValue = numericMatch[1].toLowerCase();
		const codePoint = rawValue.startsWith("x")
			? Number.parseInt(rawValue.slice(1), 16)
			: Number.parseInt(rawValue, 10);

		if (codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff)) {
			return String.fromCodePoint(codePoint);
		}
		return "\ufffd";
	}

	const key = entity.toLowerCase();
	return Object.prototype.hasOwnProperty.call(namedEntities, key) ? namedEntities[key] : `&${entity};`;
};

export const decodeHtmlEntities = (value: string): string => {
	return value.replace(/&([a-z]+|#[0-9]+|#x[a-f0-9]+);/gi, (_match: string, entity: string) => decodeHtmlEntity(entity));
};

export const stripHtml = (value: string): string => {
	const textWithoutTags = value
		// Avoid a literal HTML comment opener in JavaScript parsers that treat it as a line comment.
		.replace(/\x3c!--[\s\S]*?-->/g, " ")
		.replace(/<script\b[\s\S]*?<\/script>/gi, " ")
		.replace(/<style\b[\s\S]*?<\/style>/gi, " ")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, "\n")
		.replace(/<\/?[a-z][\w:-]*(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/gi, " ")
		.replace(/[ \t]+/g, " ")
		.replace(/\n[ \t]+/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	return decodeHtmlEntities(textWithoutTags);
};

const MAX_SOURCE_CHUNKS = 1000;

const hardSplit = (text: string, maxCharacters: number, append: (value: string) => void): void => {
	let start = 0;
	let segments: Intl.Segments | undefined;
	while (text.length - start > maxCharacters) {
		const limit = start + maxCharacters;
		let end = limit;
		while (end > start && !/\s/.test(text[end])) {
			end--;
		}
		if (end === start) {
			// A word exceeds the chunk size. Keep emoji and combining sequences intact.
			segments ??= new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
			end = segments.containing(limit).index;
			if (end <= start) {
				throw new Error("A single character exceeds the configured chunk size.");
			}
		}
		append(text.slice(start, end).trimEnd());
		start = end;
		while (start < text.length && /\s/.test(text[start])) {
			start++;
		}
	}
	if (start < text.length) {
		append(text.slice(start));
	}
};

export const chunkText = (text: string, maxCharacters: number): string[] => {
	if (!Number.isSafeInteger(maxCharacters) || maxCharacters < 1) {
		throw new Error("Invalid chunk size.");
	}
	const paragraphs = text
		.replace(/\r\n?/g, "\n")
		.split(/\n{2,}/)
		.map((paragraph: string) => paragraph.trim())
		.filter(Boolean);
	const chunks: string[] = [];
	const append = (value: string): void => {
		if (chunks.length >= MAX_SOURCE_CHUNKS) {
			throw new Error("Zoho Desk article exceeds 1000 chunks. Increase the chunk size or shorten the article.");
		}
		chunks.push(value);
	};
	let currentChunk = "";

	for (const paragraph of paragraphs) {
		if (paragraph.length > maxCharacters) {
			if (currentChunk) {
				append(currentChunk);
				currentChunk = "";
			}

			hardSplit(paragraph, maxCharacters, append);
			continue;
		}

		const nextChunk = currentChunk ? `${currentChunk}\n\n${paragraph}` : paragraph;

		if (nextChunk.length > maxCharacters) {
			if (currentChunk) {
				append(currentChunk);
			}

			currentChunk = paragraph;
		} else {
			currentChunk = nextChunk;
		}
	}

	if (currentChunk) {
		append(currentChunk);
	}

	return chunks;
};

export const normalizePlainText = (value: string): string => {
	return value
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t]+/g, " ")
		.replace(/\n[ \t]+/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
};

export const sanitizeDescriptionLabel = (value: string): string => {
	return stripHtml(value)
		.replace(/[^A-Za-z0-9]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
};
