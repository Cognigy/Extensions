const test = require("node:test");
const assert = require("node:assert/strict");
const { chunkText, stripHtml } = require("../build/helpers/text.js");

test("comparison operators survive HTML cleanup, including beside quoted attributes", () => {
	assert.equal(stripHtml("<p>Only when x < 10 and y > 5</p>"), "Only when x < 10 and y > 5");
	assert.equal(stripHtml('<p title="x > y">Value</p><!-- note -->'), "Value");
	assert.equal(stripHtml("Press &lt;Enter&gt;"), "Press <Enter>");
});

test("separators never consume the next chunk's capacity", () => {
	assert.deepEqual(chunkText("hello world", 5), ["hello", "world"]);
	assert.deepEqual(chunkText("Alpha Beta\nGamma\nDelta", 12), ["Alpha Beta", "Gamma\nDelta"]);
	assert.deepEqual(chunkText("a".repeat(490) + "\r\n" + "b".repeat(20), 500),
		["a".repeat(490), "b".repeat(20)]);
	assert.deepEqual(chunkText("one\tsecond", 6), ["one", "second"]);
	assert.deepEqual(chunkText(" \n\n  ", 500), []);
});

test("chunks preserve long words and Unicode characters at the supported boundaries", () => {
	for (const capacity of [500, 2000]) {
		for (const length of [499, 500, 501, 1999, 2000, 2001]) {
			const word = "a".repeat(length);
			const parts = chunkText(word, capacity);
			assert.equal(parts.length, Math.ceil(length / capacity));
			assert.equal(parts.join(""), word);
			assert.ok(parts.every(s => s.length && s.length <= capacity));
		}
		for (const cluster of ["\u{1f600}", "e\u0301", "\u{1f469}\u200d\u{1f4bb}"]) {
			const before = "x".repeat(capacity - 1);
			assert.deepEqual(chunkText(before + cluster, capacity), [before, cluster]);
		}
	}
});
