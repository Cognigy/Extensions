const { test } = require("node:test");
const assert = require("node:assert/strict");
const { splitSection } = require("../build/knowledge-connectors/helper/split");

test("Keep complete paragraphs, lines and words together when they fit", () => {
	const sections = "Alpha beta\n\nGamma\nDelta\n\nZeta";
	assert.deepEqual(splitSection(sections, 12, 4), [
		"Alpha beta",
		"Gamma",
		"Delta",
		"Zeta",
	]);
	assert.deepEqual(splitSection(sections, 13, 3), [
		"Alpha beta",
		"Gamma\nDelta",
		"Zeta",
	]);
	assert.deepEqual(splitSection("one two three four five", 8, 4), [
		"one two",
		"three",
		"four",
		"five",
	]);
	assert.deepEqual(splitSection("    \n\n   ", 3, 0), []);
});

test("Hard wraps leave surrogate pairs intact and preserve every non-space character", () => {
	const input = `${"a".repeat(1999)}📄${"b".repeat(2001)}`;
	const chunks = splitSection(input, 2000, 3);
	assert.deepEqual(
		chunks.map((s) => s.length),
		[1999, 2000, 3],
	);
	assert.ok(chunks.every((s) => s.isWellFormed()));
	assert.equal(chunks.join(""), input);
});

test("Reject impossible headings and stop splitting when the source limit is reached", () => {
	assert.throws(() => splitSection("abc", 0, 1), /No room/);
	assert.throws(() => splitSection("📄", 1, 1), /Unicode/);
	assert.throws(
		() => splitSection("x".repeat(2001), 2, 1000),
		/Too many chunks/,
	);
	assert.equal(splitSection("x".repeat(2000), 2, 1000).length, 1000);
});
