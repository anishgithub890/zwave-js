import { globSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join } from "node:path";

import ts from "typescript";

function visitRuntimeImports(
	node: ts.Node,
	onImport: (specifier: string, node: ts.Node) => void,
): void {
	let specifier: ts.Node | undefined;
	if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
		const clause = node.importClause;
		const bindings = clause?.namedBindings;
		if (
			clause
			&& !clause.name
			&& bindings
			&& ts.isNamedImports(bindings)
			&& bindings.elements.length > 0
			&& bindings.elements.every((element) => element.isTypeOnly)
		)
			return;
		specifier = node.moduleSpecifier;
	} else if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
		if (
			node.exportClause
			&& ts.isNamedExports(node.exportClause)
			&& node.exportClause.elements.length > 0
			&& node.exportClause.elements.every((element) => element.isTypeOnly)
		)
			return;
		specifier = node.moduleSpecifier;
	} else if (
		ts.isImportEqualsDeclaration(node)
		&& !node.isTypeOnly
		&& ts.isExternalModuleReference(node.moduleReference)
	) {
		specifier = node.moduleReference.expression;
	} else if (
		ts.isCallExpression(node)
		&& (node.expression.kind === ts.SyntaxKind.ImportKeyword
			|| (ts.isIdentifier(node.expression)
				&& node.expression.text === "require"))
	) {
		specifier = node.arguments[0];
	}

	if (specifier && ts.isStringLiteralLike(specifier)) {
		onImport(specifier.text, node);
	}
	ts.forEachChild(node, (child) => visitRuntimeImports(child, onImport));
}

for (const manifest of globSync("packages/*/package.json").sort()) {
	const pkg = JSON.parse(readFileSync(manifest, "utf8"));
	const allowed = new Set([
		pkg.name,
		...Object.keys(pkg.dependencies ?? {}),
		...Object.keys(pkg.peerDependencies ?? {}),
		...Object.keys(pkg.optionalDependencies ?? {}),
	]);
	const directory = dirname(manifest);
	const sources = globSync("src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", {
		cwd: directory,
		exclude: [
			"**/*.d.{ts,mts,cts}",
			"**/*.test.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
			"**/test/**",
		],
	}).sort();

	for (const source of sources) {
		const path = join(directory, source);
		const tree = ts.createSourceFile(
			path,
			readFileSync(path, "utf8"),
			ts.ScriptTarget.Latest,
		);
		const missing = new Set<string>();
		visitRuntimeImports(tree, (specifier, node) => {
			if (/^[./#]/.test(specifier) || isBuiltin(specifier)) return;

			const segments = specifier.split("/");
			const dependency = segments
				.slice(0, specifier.startsWith("@") ? 2 : 1)
				.join("/");
			// CC code generation replaces this decorator import with a local validator.
			if (
				pkg.name === "@zwave-js/cc"
				&& specifier === "@zwave-js/transformers"
				&& ts.isImportDeclaration(node)
				&& node.importClause
				&& !node.importClause.name
				&& node.importClause.namedBindings
				&& ts.isNamedImports(node.importClause.namedBindings)
				&& node.importClause.namedBindings.elements.length === 1
				&& !node.importClause.namedBindings.elements[0].propertyName
				&& node.importClause.namedBindings.elements[0].name.text
					=== "validateArgs"
			)
				return;
			if (!allowed.has(dependency)) missing.add(dependency);
		});
		for (const dependency of missing) {
			console.error(
				`${path}: ${pkg.name} must declare runtime dependency ${dependency}`,
			);
			process.exitCode = 1;
		}
	}
}
