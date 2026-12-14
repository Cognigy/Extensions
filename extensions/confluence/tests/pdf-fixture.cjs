const { deflateSync } = require("node:zlib");

// Generate actual PDFs with compressed, independently addressable page streams.
// Keep the integration tests independent of Confluence, credentials and binary fixtures.
function makePdf(...pages) {
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [ " +
			pages.map((_, i) => 4 + 2 * i + " 0 R").join(" ") +
			" ] /Count " +
			pages.length +
			" >>",
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
	];
	for (const [i, text] of pages.entries()) {
		const content = text
			? "BT /F1 11 Tf 50 740 Td 13 TL " +
				text
					.split("\n")
					.map((line) => "(" + line.replace(/[\\()]/g, "\\$&") + ") Tj T*")
					.join(" ") +
				" ET"
			: "";
		const stream = deflateSync(Buffer.from(content, "latin1"));
		objects.push(
			"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents " +
				(5 + i * 2) +
				" 0 R >>",
			"<< /Length " +
				stream.length +
				" /Filter /FlateDecode >>\nstream\n" +
				stream.toString("latin1") +
				"\nendstream",
		);
	}
	let output = "%PDF-1.6\n%\xe2\xe3\xcf\xd3\n";
	const offsets = [];
	for (const [i, value] of objects.entries()) {
		offsets.push(output.length);
		output += i + 1 + " 0 obj\n" + value + "\nendobj\n";
	}
	const start = output.length;
	output +=
		"xref\n0 " +
		(objects.length + 1) +
		"\n0000000000 65535 f \n" +
		offsets.map((n) => String(n).padStart(10, "0") + " 00000 n \n").join("");
	output +=
		"trailer\n<< /Size " +
		(objects.length + 1) +
		" /Root 1 0 R >>\nstartxref\n" +
		start +
		"\n%%EOF\n";
	return new Uint8Array(Buffer.from(output, "latin1"));
}
module.exports = { makePdf };
