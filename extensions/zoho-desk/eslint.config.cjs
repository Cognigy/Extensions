const ts = require("typescript-eslint");

module.exports = [{
	files: ["src/**/*.ts"],
	languageOptions: { parser: ts.parser },
	plugins: { "@typescript-eslint": ts.plugin },
	rules: {
		"eqeqeq": ["error", "always", { null: "ignore" }],
		"no-var": "error",
		"no-trailing-spaces": "error",
		"no-dupe-keys": "error",
		"no-unreachable": "error",
		"no-fallthrough": "error",
		"semi": ["error", "always"],
		"@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
		"@typescript-eslint/no-non-null-asserted-optional-chain": "error"
	}
}];
