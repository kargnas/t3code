import { expect, it } from "vite-plus/test";

import { splitTextLinks } from "./textLinks.ts";

it.each<[string, ReadonlyArray<readonly [label: string, url: string]>]>([
  [
    "통과했습니다(https://github.com/example/repo/pull/12). 어떻게 할까요?",
    [["https://github.com/example/repo/pull/12", "https://github.com/example/repo/pull/12"]],
  ],
  [
    "https://example.com/a/index.html (Tailscale에 연결된 기기에서 열립니다)",
    [["https://example.com/a/index.html", "https://example.com/a/index.html"]],
  ],
  ["https://example.com/a를 봐 주세요", [["https://example.com/a", "https://example.com/a"]]],
  ["[비교 페이지](https://example.com/b)를 봐 주세요", [["비교 페이지", "https://example.com/b"]]],
  [
    String.raw`[\[Bot\] title](https://example.com/x) 확인`,
    [["[Bot] title", "https://example.com/x"]],
  ],
  [
    "<t3-thread://v2/env-1/thread-1> 와 [작업](t3-thread://v2/env-1/thread-2)",
    [
      ["t3-thread://v2/env-1/thread-1", "t3-thread://v2/env-1/thread-1"],
      ["작업", "t3-thread://v2/env-1/thread-2"],
    ],
  ],
  [
    "„https://example.com/a“ gesendet, «https://example.com/b», espera",
    [
      ["https://example.com/a", "https://example.com/a"],
      ["https://example.com/b", "https://example.com/b"],
    ],
  ],
  ["[주의: https://example.com/in] 확인", [["https://example.com/in", "https://example.com/in"]]],
  ["https://example.com/k/ab_ 확인", [["https://example.com/k/ab_", "https://example.com/k/ab_"]]],
  ["주소는 `https://example.com/a`를 보세요", [["https://example.com/a", "https://example.com/a"]]],
  [
    "[a](javascript:alert(1)) [b](&#106;avascript://x) [c](file:///tmp/a) [d](data:text/html,x) " +
      "[e](mailto:a@example.com) [f](vscode://file/a) [g](./docs/a.md) javascript://x " +
      "file:///tmp/a data://x mailto:a@example.com a@example.com vscode://file/a ./docs/a.md",
    [],
  ],
  ["링크가 없는 **질문**입니다", []],
])("finds the links of %j", (text, expected) => {
  const parts = splitTextLinks(text);
  expect(parts.flatMap(({ link }) => (link === null ? [] : [[link.label, link.url]]))).toEqual(
    expected,
  );
  expect(parts.map((part) => part.source).join("")).toBe(text);
});
