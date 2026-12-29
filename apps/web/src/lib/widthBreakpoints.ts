const WIDTH_FEATURE =
  /\(\s*(?:width\s*(?<compare>>=|<=|>|<)|(?<bound>min|max)-width\s*:)\s*(?<value>[\d.]+)(?<unit>px|rem)\s*\)/g;
const HEIGHT_FEATURE = /\((?:min-|max-)?height\b/;
// A rem in a media query is the browser's own font size, whatever the page sets.
const MEDIA_REM_PX = 16;

/** The media query as it reads in a window of `width`, with its other conditions left alone. */
export function mediaTextAtWidth(mediaText: string, width: number): string {
  return mediaText.replace(
    WIDTH_FEATURE,
    (_match, compare: string | undefined, bound: string | undefined, value: string, unit) => {
      const limit = Number(value) * (unit === "rem" ? MEDIA_REM_PX : 1);
      const matches =
        compare === ">"
          ? width > limit
          : compare === "<"
            ? width < limit
            : compare === ">=" || bound === "min"
              ? width >= limit
              : width <= limit;
      return matches ? "(min-width: 0px)" : "(max-width: 0px)";
    },
  );
}

/** Marks the parts of the document that go by the wide width. */
export const WIDE_BREAKPOINTS_ATTRIBUTE = "data-wide-breakpoints";

function isMediaRule(rule: CSSRule): rule is CSSMediaRule {
  return "media" in rule && "conditionText" in rule;
}

function hasRules(rule: object): rule is CSSGroupingRule {
  return "cssRules" in rule && "insertRule" in rule;
}

interface WidthQueries {
  readonly document: Map<CSSMediaRule, string>;
  readonly wideParts: Map<CSSMediaRule, string>;
}

/** Notes `rule` and every rule under it that has a width condition. */
function collectWidthRules(rule: CSSRule, queries: Map<CSSMediaRule, string>): void {
  if (isMediaRule(rule)) queries.set(rule, rule.media.mediaText);
  if (hasRules(rule)) for (const inner of rule.cssRules) collectWidthRules(inner, queries);
}

/**
 * Splits each rule under a width condition into one for the wide parts and one for all the rest, and
 * takes out those under a height condition.
 */
function splitWidthRules(owner: CSSStyleSheet | CSSGroupingRule, queries: WidthQueries): void {
  const wide = `[${WIDE_BREAKPOINTS_ATTRIBUTE}]`;
  // A condition nested in a style rule holds plain declarations, which `@scope` cannot take.
  const [scopeWide, scopeRest] =
    "selectorText" in owner
      ? [`&:where(${wide}, ${wide} *)`, `&:where(:not(${wide}, ${wide} *))`]
      : [`@scope (${wide})`, `@scope (:root) to (${wide})`];
  for (let index = owner.cssRules.length - 1; index >= 0; index -= 1) {
    const rule = owner.cssRules[index]!;
    if (isMediaRule(rule) && HEIGHT_FEATURE.test(rule.media.mediaText)) {
      owner.deleteRule(index);
      continue;
    }
    if (!isMediaRule(rule) || mediaTextAtWidth(rule.media.mediaText, 0) === rule.media.mediaText) {
      if (hasRules(rule)) splitWidthRules(rule, queries);
      continue;
    }
    const { mediaText } = rule.media;
    const rules = Array.from(rule.cssRules, (inner) => inner.cssText).join("\n");
    owner.deleteRule(index);
    owner.insertRule(`@media ${mediaText} { ${scopeWide} { ${rules} } }`, index);
    owner.insertRule(`@media ${mediaText} { ${scopeRest} { ${rules} } }`, index);
    collectWidthRules(owner.cssRules[index]!, queries.document);
    collectWidthRules(owner.cssRules[index + 1]!, queries.wideParts);
  }
}

/**
 * Lets a document's width breakpoints follow the widths it is given instead of its window's, and
 * leaves it without height breakpoints. When a window crosses a breakpoint, Chromium styles and lays
 * out everything the document shows again.
 */
export function createWidthBreakpoints(target: Document): {
  /** Takes in the style sheets the document has now. */
  readonly refresh: () => void;
  /** `wide` is for the parts under `WIDE_BREAKPOINTS_ATTRIBUTE`, `width` for all the rest. */
  readonly setWidths: (width: number, wide: number) => void;
} {
  const queries: WidthQueries = { document: new Map(), wideParts: new Map() };
  const sheets = new WeakSet<CSSStyleSheet>();
  let widths: { readonly width: number; readonly wide: number } | null = null;
  const applyTo = (rules: ReadonlyMap<CSSMediaRule, string>, width: number) => {
    for (const [rule, mediaText] of rules) {
      const next = mediaTextAtWidth(mediaText, width);
      if (rule.media.mediaText !== next) rule.media.mediaText = next;
    }
  };
  const apply = () => {
    if (widths === null) return;
    applyTo(queries.document, widths.width);
    applyTo(queries.wideParts, widths.wide);
  };
  return {
    refresh: () => {
      for (const sheet of target.styleSheets) {
        if (sheets.has(sheet)) continue;
        sheets.add(sheet);
        splitWidthRules(sheet, queries);
      }
      apply();
    },
    setWidths: (width, wide) => {
      if (widths?.width === width && widths.wide === wide) return;
      widths = { width, wide };
      apply();
    },
  };
}
