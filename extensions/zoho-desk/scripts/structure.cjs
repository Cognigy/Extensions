// Development check. Run after transpilation so the SDK has expanded shared field definitions.
const assert = require("node:assert/strict");
const path = require("node:path");
const ts = require("typescript");
const { nodes } = require("../build/module.js").default;

const root = path.resolve(__dirname, "..");
const project = ts.getParsedCommandLineOfConfigFile(path.join(root, "tsconfig.json"), { noEmit: true }, {
	...ts.sys,
	onUnRecoverableConfigFileDiagnostic: error => assert.fail(ts.flattenDiagnosticMessageText(error.messageText, "\n"))
});
const program = ts.createProgram(project.fileNames, project.options);
const checker = program.getTypeChecker();
const registered = new Map(nodes.map(node => [node.type, node]));
assert.equal(registered.size, nodes.length, "Duplicate registered node type");
assert.equal(nodes.filter(node => !node.parentType).length, 28, "Expected 28 workflow nodes");
assert.equal(nodes.filter(node => node.parentType).length, 6, "Expected 6 child nodes");

function checkParams(source, handler, node) {
	const { type } = node;
	const annotation = handler?.parameters?.[0]?.type;
	assert(annotation && ts.isTypeReferenceNode(annotation), `${type} needs a typed function parameter`);
	const params = checker.getTypeAtLocation(annotation);
	const declaration = params.getSymbol()?.declarations?.find(ts.isInterfaceDeclaration);
	assert(declaration?.getSourceFile() === source && /^I\w+Params$/.test(declaration.name.text) &&
		declaration.heritageClauses?.some(clause => clause.types.some(base =>
			base.expression.getText(source) === "INodeFunctionBaseParams")),
		`${type} needs a local I...Params interface extending INodeFunctionBaseParams`);

	// Resolve inherited and intersection members, including IStorageConfig.
	const config = checker.getTypeOfSymbolAtLocation(params.getProperty("config"), annotation);
	assert.equal(checker.getIndexInfosOfType(config).length, 0, `${type} config must not have an index signature`);
	for (const key of ["connection", "storeLocation", "inputKey", "contextKey"]) {
		assert(config.getProperty(key), `${type} config is missing ${key}`);
	}
	const connection = checker.getTypeOfSymbolAtLocation(config.getProperty("connection"), annotation);
	assert.equal(connection.getSymbol()?.name, "IZohoDeskConnection", `${type} needs a typed Zoho Desk connection`);
	assert.deepEqual(config.getProperties().map(field => field.name).sort(), node.fields.map(field => field.key).sort(),
		`${type} config keys differ from the registered fields`);
}

for (const file of ts.sys.readDirectory(path.join(root, "src/nodes"), [".ts"])) {
	const source = program.getSourceFile(file);
	assert(source, `${file} is missing from tsconfig.json`);
	const calls = [];
	function visit(item) {
		if (ts.isCallExpression(item) && ts.isIdentifier(item.expression) && item.expression.text === "createNodeDescriptor") {
			calls.push(item);
		}
		ts.forEachChild(item, visit);
	}
	visit(source);
	assert.equal(calls.length, 1, `${file} must contain one descriptor`);
	const descriptor = calls[0].arguments[0];
	assert(descriptor && ts.isObjectLiteralExpression(descriptor), `${file} needs a direct descriptor object`);
	const property = key => descriptor.properties.find(item => item.name?.text === key);
	const literal = property("type")?.initializer;
	assert(literal && ts.isStringLiteral(literal), `${file} needs a literal node type`);
	const type = literal.text;
	assert.equal(path.basename(file), type + ".ts", `Unexpected source filename for ${type}`);
	const node = registered.get(type);
	assert(node, `${type} is unregistered or declared more than once`);
	registered.delete(type);
	const handler = property("function");
	if (node.parentType) {
		assert.equal(property("parentType")?.initializer?.text, node.parentType, `Incorrect parent of ${type}`);
		assert(!handler && !node.function, `${type} must not define a function`);
	} else {
		assert.equal(typeof node.function, "function", `${type} has no registered function`);
		checkParams(source, handler?.initializer ?? handler, node);
	}
}
assert.deepEqual([...registered.keys()], [], "Registered nodes missing a direct descriptor file");
console.log("Zoho Desk node structure verified (28 workflow nodes and 6 children).");
