import { createRequire } from "node:module";

/*
 * A small JSX reader for the layout guards.
 *
 * The first guards in this folder matched source text, and text lies: a comment
 * that mentions `<Modal>` read as a modal, a comment quoting `textAlign: "left"`
 * read as code. Nothing here looks at text — it parses the file with the
 * TypeScript compiler the app already depends on and walks real JSX elements,
 * so comments, strings and dead branches cannot impersonate a component.
 *
 * Two questions the guards needed and regexes could not answer:
 *   "which element contains this one?"   and   "what props does it carry?"
 */

const require = createRequire(new URL("../package.json", import.meta.url));
const ts = require("typescript");

/** Parse a .tsx file and return its source file node. */
export function parse(source, fileName = "file.tsx") {
  return ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
}

/**
 * The tag name of a JSX element: `View` for <View>, `styles.Page` for <styles.Page>.
 * A <Tag>…</Tag> keeps its name on `openingElement`; only a self-closing
 * <Tag /> carries `tagName` itself. Reading `node.tagName` alone silently
 * returns undefined for every element with children — which is most of them.
 */
export function tagName(node) {
  const name = node.tagName ?? node.openingElement?.tagName;
  return name ? name.getText() : null;
}

/**
 * Attribute nodes of either JSX element shape.
 *
 * Both shapes expose `attributes`, but a <Tag>…</Tag> exposes it on the opening
 * element and TypeScript types it as a JsxAttributes *node* — not the array of
 * properties the guards want. Coercing to an array here is what keeps every
 * caller from repeating this mistake (it produced `props.some is not a
 * function` the first time round).
 */
function attributesOf(node) {
  const attributes = node.attributes ?? node.openingElement?.attributes;
  if (!attributes) return [];
  return Array.isArray(attributes) ? attributes : (attributes.properties ?? []);
}

/** True when the element has `prop` (any value). */
export function hasProp(node, prop) {
  return attributesOf(node).some(
    (attr) => ts.isJsxAttribute(attr) && attr.name.getText() === prop,
  );
}

/** The value of a JSX attribute as source text, braces stripped: `scroll={false}` -> "false". */
export function propText(node, prop) {
  const attr = attributesOf(node).find(
    (candidate) =>
      ts.isJsxAttribute(candidate) && candidate.name.getText() === prop,
  );
  if (!attr?.initializer) return undefined;
  const text = attr.initializer.getText();
  return text.replace(/^\{/, "").replace(/\}$/, "").trim();
}

/**
 * Every JSX element in the file, with the chain of enclosing JSX elements
 * (outermost first). Anything inside a plain JS expression is still found; what
 * is excluded is text, because comments and strings are not JSX nodes.
 */
export function elements(source, fileName) {
  const file = parse(source, fileName);
  const found = [];

  const visit = (node, ancestors) => {
    const isElement = ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
    const next = isElement ? [...ancestors, node] : ancestors;
    if (isElement) found.push({ node, ancestors });
    ts.forEachChild(node, (child) => visit(child, next));
  };
  visit(file, []);
  return found.map(({ node, ancestors }) => ({
    name: tagName(node),
    props: attributesOf(node),
    // ancestors keep their own node and props: a guard asks "is this Page
    // scroll={false}" about an ancestor, not just its name
    ancestors: ancestors.map((ancestor) => ({
      name: tagName(ancestor),
      node: ancestor,
      props: attributesOf(ancestor),
    })),
    node,
  }));
}

/** JSX elements whose tag is one of `names`. */
export function elementsNamed(source, names, fileName) {
  const wanted = new Set(Array.isArray(names) ? names : [names]);
  return elements(source, fileName).filter((el) => wanted.has(el.name));
}

export { ts };
