import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";

const root = process.cwd();
const configPath = resolve(root, "tsconfig.json");
const config = ts.readConfigFile(configPath, ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
if (parsed.errors.length) throw new Error(ts.flattenDiagnosticMessageText(parsed.errors[0].messageText, "\n"));

const fromRoot = (path: string) => relative(root, path).replaceAll("\\", "/");
const modules = new Map(parsed.fileNames
  .map(path => [fromRoot(path), path] as const)
  .filter(([name]) => name.startsWith("src/") && !name.endsWith(".d.ts")));
const graph = new Map<string, Set<string>>();
const typeGraph = new Map<string, Set<string>>();
const cache = ts.createModuleResolutionCache(root, name => name, parsed.options);
const crossLayer = new Set<string>();
const servicePath = "src/server/services/";
const routePath = "src/server/routes/";
const layer = (name: string) => name.split("/")[1];

for (const [name, path] of modules) {
  const runtime = new Set<string>();
  const types = new Set<string>();
  graph.set(name, runtime);
  typeGraph.set(name, types);
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);

  function record(specifier: ts.Expression | undefined, typeOnly: boolean) {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return;
    const found = ts.resolveModuleName(specifier.text, path, parsed.options, ts.sys, cache).resolvedModule;
    if (!found) return;
    const target = fromRoot(found.resolvedFileName);
    if (!modules.has(target)) return;
    (typeOnly ? types : runtime).add(target);
    if ((layer(name) !== "shared" && layer(target) !== "shared" && layer(name) !== layer(target))
      || (layer(name) === "shared" && layer(target) !== "shared")) {
      crossLayer.add(`${name} -> ${target}${typeOnly ? " (type)" : ""}`);
    }
  }

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const typeOnly = clause?.isTypeOnly || Boolean(!clause?.name && named && ts.isNamedImports(named)
        && named.elements.length > 0 && named.elements.every(entry => entry.isTypeOnly));
      record(node.moduleSpecifier, typeOnly);
    } else if (ts.isExportDeclaration(node)) {
      const named = node.exportClause;
      record(node.moduleSpecifier, node.isTypeOnly || Boolean(named && ts.isNamedExports(named)
        && named.elements.length > 0 && named.elements.every(entry => entry.isTypeOnly)));
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      record(node.arguments[0], false);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node.argument.literal, true);
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
}

function cycles(edges: Map<string, Set<string>>): string[][] {
  const visited = new Set<string>();
  const order: string[] = [];
  const reverse = new Map([...edges.keys()].map(name => [name, new Set<string>()]));

  for (const [source, targets] of edges) {
    for (const target of targets) reverse.get(target)?.add(source);
  }

  function orderVisit(name: string) {
    if (visited.has(name)) return;
    visited.add(name);
    for (const target of edges.get(name) ?? []) orderVisit(target);
    order.push(name);
  }
  for (const name of edges.keys()) orderVisit(name);

  visited.clear();
  function componentVisit(name: string, component: string[]) {
    if (visited.has(name)) return;
    visited.add(name);
    component.push(name);
    for (const target of reverse.get(name) ?? []) componentVisit(target, component);
  }
  const groups: string[][] = [];
  for (const name of order.reverse()) {
    if (visited.has(name)) continue;
    const component: string[] = [];
    componentVisit(name, component);
    if (component.length > 1 || edges.get(name)?.has(name)) groups.push(component.sort());
  }
  return groups.sort((a, b) => a[0].localeCompare(b[0]));
}

const edgeCount = (edges: Map<string, Set<string>>) =>
  [...edges.values()].reduce((sum, targets) => sum + targets.size, 0);
const combined = new Map([...graph].map(([name, edges]) =>
  [name, new Set([...edges, ...(typeGraph.get(name) ?? [])])] as const));
const topFanOut = [...combined].map(([file, edges]) => ({ file, imports: edges.size }))
  .sort((a, b) => b.imports - a.imports || a.file.localeCompare(b.file)).slice(0, 12);

const report = {
  sourceModules: modules.size,
  runtimeEdges: edgeCount(graph),
  typeOnlyEdges: edgeCount(typeGraph),
  runtimeCycles: cycles(graph),
  cyclesIncludingTypes: cycles(combined),
  crossLayerImports: [...crossLayer].sort(),
  runtimeServiceCoupling: [...graph].flatMap(([from, targets]) =>
    (from.startsWith(servicePath) || from.startsWith(routePath))
      ? [...targets].filter(to => to.startsWith(servicePath)).map(to => `${from} -> ${to}`)
      : []
  ).sort(),
  topFanOut
};

console.log(JSON.stringify(report, null, 2));
if (process.argv.includes("--check") && (report.runtimeCycles.length || report.crossLayerImports.length)) {
  process.exitCode = 1;
}
