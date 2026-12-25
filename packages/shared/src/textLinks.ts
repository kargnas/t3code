import type { Link, Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { bareUrlText } from "./markdownLinks.ts";
import {
  isBareLink,
  remarkEndAutolinksAtScriptPunctuation,
} from "./markdownScriptPunctuationAutolinks.ts";
import { parseThreadLinkHref } from "./threadLinks.ts";
import { isWebUrl } from "./url.ts";

export interface LinkedTextPart {
  /** As written in the text: a link's whole Markdown, or its bare URL. */
  readonly source: string;
  readonly link: { readonly url: string; readonly label: string } | null;
}

const SYNTAX_SHOWN_AS_WRITTEN = [
  "codeFenced",
  "codeIndented",
  "codeText",
  "definition",
  "htmlFlow",
  "htmlText",
  "labelStartImage",
];

const linkParser = unified()
  .data("micromarkExtensions", [{ disable: { null: SYNTAX_SHOWN_AS_WRITTEN } }])
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkEndAutolinksAtScriptPunctuation);

const linksIn = (node: Root | RootContent): { node: Link; next: RootContent | undefined }[] =>
  "children" in node
    ? node.children.flatMap((child, index) =>
        child.type === "link" ? [{ node: child, next: node.children[index + 1] }] : linksIn(child),
      )
    : [];

const nodeText = (node: RootContent): string =>
  "children" in node ? node.children.map(nodeText).join("") : "value" in node ? node.value : "";

/** Splits out the web and T3 thread links of `text`; the sources of all parts join back to it. */
export function splitTextLinks(text: string): ReadonlyArray<LinkedTextPart> {
  const parts: LinkedTextPart[] = [];
  let end = 0;
  if (/:\/\/|www\./i.test(text)) {
    let cursor = 0;
    for (const { node, next } of linksIn(linkParser.runSync(linkParser.parse(text), text))) {
      const written = nodeText(node);
      let { url } = node;
      let label = written;
      let source = text.slice(node.position?.start.offset, node.position?.end.offset);
      if (isBareLink(node, text)) {
        // GFM runs a bare URL on over the backtick that closes a code span around it, and ends one
        // before the `_` or `~` it may close with.
        const suffix = next?.type === "text" ? (/^[_~]+/.exec(next.value)?.[0] ?? "") : "";
        label = source = bareUrlText((written + suffix).split("`", 1)[0]!);
        url = url.slice(0, url.length - written.length) + label;
      }
      // GFM gives a URL inside unbalanced square brackets no position.
      const start = node.position?.start.offset ?? text.indexOf(source, cursor);
      if (start < 0) continue;
      cursor = start + source.length;
      if (label.trim() === "" || !(isWebUrl(url) || parseThreadLinkHref(url) !== null)) continue;
      if (start > end) parts.push({ source: text.slice(end, start), link: null });
      parts.push({ source, link: { url, label } });
      end = cursor;
    }
  }
  if (end < text.length || parts.length === 0) parts.push({ source: text.slice(end), link: null });
  return parts;
}
