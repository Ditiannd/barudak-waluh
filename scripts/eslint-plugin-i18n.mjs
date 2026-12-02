/**
 * Local ESLint plugin enforcing N4 / T-013:
 * Blocks hard-coded UI copy in Astro templates and Preact JSX islands/components.
 */

const HAS_LETTER_RE = /[A-Za-z\u00C0-\u024F]/;
const TRANSLATABLE_ATTRS = new Set(['aria-label', 'placeholder', 'title', 'alt']);
const IGNORED_RAW_PARENTS = new Set(['style', 'script']);

/**
 * @typedef {{
 *   type?: string;
 *   name?: string | { type?: string; name?: string };
 *   value?: unknown;
 *   openingElement?: { name?: { type?: string; name?: string } };
 *   parent?: AstNode;
 * }} AstNode
 */

/** @param {AstNode} node */
function isInsideIgnoredTag(node) {
  let current = node.parent;
  while (current) {
    const jsxTagName =
      current.type === 'JSXElement' &&
      current.openingElement?.name?.type === 'JSXIdentifier' &&
      typeof current.openingElement.name.name === 'string'
        ? current.openingElement.name.name.toLowerCase()
        : null;
    if (jsxTagName && IGNORED_RAW_PARENTS.has(jsxTagName)) {
      return true;
    }
    if (typeof current.name === 'string' && IGNORED_RAW_PARENTS.has(current.name.toLowerCase())) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

/** @type {import('eslint').Rule.RuleModule} */
const noHardcodedStringsRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow hard-coded UI text in Astro pages and Preact components; use i18n keys.',
    },
    schema: [],
    messages: {
      hardcodedText:
        'Hard-coded UI string "{{snippet}}" is not allowed. Move copy to apps/web/src/i18n/*.json and render via t().',
      hardcodedAttr:
        'Hard-coded UI attribute {{attr}}="{{snippet}}" is not allowed. Use an i18n key via t().',
    },
  },
  create(context) {
    /** @param {AstNode} node */
    function checkTextNode(node) {
      if (isInsideIgnoredTag(node)) {
        return;
      }
      const value = typeof node.value === 'string' ? node.value.trim() : '';
      if (!value || !HAS_LETTER_RE.test(value)) {
        return;
      }
      const snippet = value.length > 40 ? `${value.slice(0, 37)}...` : value;
      context.report({
        node: /** @type {import('eslint').Rule.Node} */ (/** @type {unknown} */ (node)),
        messageId: 'hardcodedText',
        data: { snippet },
      });
    }

    /** @param {AstNode} node */
    function checkAttribute(node) {
      const attrName =
        typeof node.name === 'object' && node.name?.type === 'JSXIdentifier'
          ? node.name.name
          : typeof node.name === 'string'
            ? node.name
            : null;
      if (!attrName || !TRANSLATABLE_ATTRS.has(attrName)) {
        return;
      }
      const attrValue = /** @type {AstNode | undefined} */ (node.value);
      if (attrValue?.type !== 'Literal' || typeof attrValue.value !== 'string') {
        return;
      }
      const trimmed = attrValue.value.trim();
      if (!trimmed || !HAS_LETTER_RE.test(trimmed)) {
        return;
      }
      const snippet = trimmed.length > 40 ? `${trimmed.slice(0, 37)}...` : trimmed;
      context.report({
        node: /** @type {import('eslint').Rule.Node} */ (/** @type {unknown} */ (attrValue)),
        messageId: 'hardcodedAttr',
        data: { attr: attrName, snippet },
      });
    }

    return /** @type {import('eslint').Rule.RuleListener} */ ({
      JSXText: checkTextNode,
      AstroRawText: checkTextNode,
      HTMLText: checkTextNode,
      JSXAttribute: checkAttribute,
    });
  },
};

export const barudakI18nPlugin = {
  rules: {
    'no-hardcoded-strings': noHardcodedStringsRule,
  },
};

export default barudakI18nPlugin;
