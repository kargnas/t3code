import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { attachmentContextRecord } from "../../lib/composerContextRecords";
import { isImageAttachment } from "../../types";
import {
  partitionUserMessageFiles,
  resolveUserMessageAttachments,
} from "../chat/TimelineUserMessageRow.logic";

import {
  computePreservedUpwardScrollTop,
  deriveFloatingBotBubbles,
  type FloatingBotBubble,
  type FloatingBotBubbleGroup,
  type FloatingBotGroupTurns,
  floatingBotGroupStage,
  groupFloatingBotBubbles,
  heldLocalImagePreviews,
  resolveFloatingBotDeliveryStatusBubbleId,
  selectFloatingBotRows,
  shouldAutoLoadEarlierFloatingBotHistory,
  takeFloatingBotGroupTurn,
} from "./floatingBotTimeline";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import {
  DEFAULT_THREAD_DELIVERY_STATUS_RULES,
  matchesFromThreadDeliveryStatusRuleIds,
} from "@t3tools/contracts/threadDeliveryStatus";
import {
  MessageId,
  type ProviderTurnId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

const THREAD_ID = ThreadId.make("bot-local");
const RUN_ID = RunId.make("run-1");
const NOW = DateTime.makeUnsafe("2026-12-18T12:00:00.000Z");

function makeProjectedRow(
  item: OrchestrationV2TurnItem,
  position: number,
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility: "local",
    sourceThreadId: THREAD_ID,
    sourceItemId: item.id,
    item,
  };
}

function baseFields(
  id: string,
  ordinal: number,
  options: { readonly providerTurnId?: ProviderTurnId; readonly runId?: RunId | null } = {},
) {
  return {
    id: TurnItemId.make(id),
    threadId: THREAD_ID,
    ordinal,
    runId: options.runId === undefined ? RUN_ID : options.runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: options.providerTurnId ?? null,
    nativeItemRef: null,
    parentItemId: null,
    source: { kind: "system" as const },
    status: "completed" as const,
    title: null,
    startedAt: NOW,
    completedAt: NOW,
    updatedAt: NOW,
  };
}

type Fields = ReturnType<typeof baseFields>;

function userMessage(
  fields: Fields,
  text: string,
  sender: Partial<
    Pick<
      Extract<OrchestrationV2TurnItem, { type: "user_message" }>,
      "createdBy" | "creationSource" | "inputIntent" | "scheduledTaskId"
    >
  > = {},
): OrchestrationV2TurnItem {
  return {
    ...fields,
    type: "user_message",
    messageId: MessageId.make(`m-${fields.id}`),
    text,
    inputIntent: "turn_start",
    createdBy: "user",
    creationSource: "web",
    attachments: [],
    ...sender,
  };
}

function assistantMessage(fields: Fields, text: string): OrchestrationV2TurnItem {
  return {
    ...fields,
    type: "assistant_message",
    messageId: MessageId.make(`m-${fields.id}`),
    text,
    streaming: false,
  };
}

function sendMessage(fields: Fields, message: string, final: boolean): OrchestrationV2TurnItem {
  const sent = { emotion: { label: "happy" as const }, final };
  return {
    ...fields,
    type: "dynamic_tool",
    toolName: "send_message",
    input: { message, ...sent },
    output: { sentMessage: message, ...sent },
  };
}

function providerError(
  fields: Fields,
  message: string,
  failureClass: "usage_limit" | "provider_error" = "usage_limit",
): OrchestrationV2TurnItem {
  return {
    ...fields,
    status: "failed",
    type: "error",
    failure: { class: failureClass, message, code: null, retryable: null },
  };
}

/** As the feed does: from the rows it selects, which have to give the same bubbles as every row. */
function deriveBubbles(input: Parameters<typeof deriveFloatingBotBubbles>[0]) {
  const bubbles = deriveFloatingBotBubbles({
    ...input,
    visibleTurnItems: selectFloatingBotRows(input.visibleTurnItems),
  });
  expect(bubbles).toEqual(deriveFloatingBotBubbles(input));
  return bubbles;
}

function bubblesOf(items: ReadonlyArray<OrchestrationV2TurnItem>) {
  return deriveBubbles({
    visibleTurnItems: items.map((item, index) => makeProjectedRow(item, index + 1)),
    optimisticMessages: [],
  }).map((bubble) =>
    bubble.kind === "error"
      ? bubble.message
      : bubble.kind === "automation"
        ? bubble.runs.map((run) => run.summary).join(", ")
        : bubble.text,
  );
}

describe("floatingBotTimeline", () => {
  it("shows what the user wrote and what the bot sent, and none of the run's other text or steps", () => {
    const turn = { providerTurnId: "turn-1" as ProviderTurnId };
    const rows = [
      userMessage(baseFields("u1", 1, turn), "mbp4 배포됐어?"),
      assistantMessage(baseFields("a0", 2, turn), "확인해 보겠습니다."),
      {
        ...baseFields("c1", 3, turn),
        type: "command_execution",
        input: "ssh mbp-m4 version",
        description: "Check mbp4 version",
      },
      sendMessage(baseFields("dt0", 4, turn), "버전을 확인하는 중입니다.", false),
      sendMessage(baseFields("dt1", 5, turn), "배포 완료했습니다.", true),
      assistantMessage(baseFields("a1", 6, turn), "배포 완료했습니다."),
      userMessage(baseFields("u2", 7), "하위 스레드 보고", {
        createdBy: "agent",
        creationSource: "mcp",
      }),
      assistantMessage(baseFields("a2", 8), "보고를 확인했습니다."),
    ] satisfies OrchestrationV2TurnItem[];

    const visibleTurnItems = rows.map((item, index) => makeProjectedRow(item, index + 1));
    const bubbles = deriveBubbles({
      visibleTurnItems,
      optimisticMessages: [
        { id: "m-u1", text: "mbp4 배포됐어?", attachments: [], createdAt: "2026-12-18T12:00:00Z" },
        {
          id: "m-pending",
          text: "다음 작업 시작해줘",
          attachments: [],
          createdAt: "2026-12-18T12:01:00Z",
        },
      ],
    });

    expect(bubbles).toMatchObject([
      { kind: "user", messageId: "m-u1", pending: false },
      { kind: "assistant", text: "버전을 확인하는 중입니다.", botMessage: { final: false } },
      {
        kind: "assistant",
        id: "a1",
        text: "배포 완료했습니다.",
        botMessage: { emotion: "happy", final: true },
      },
      { kind: "user", messageId: "m-pending", pending: true },
    ]);
    // The feed's rows re-render when their bubble does, and an answer updates the items many times.
    const updated = deriveBubbles({ visibleTurnItems, optimisticMessages: [] });
    updated.forEach((bubble, index) => expect(bubble).toBe(bubbles[index]));
    const steps = visibleTurnItems.filter(({ item }) => item.type === "command_execution");
    expect(steps).toHaveLength(1);
    expect(selectFloatingBotRows(steps)).toEqual([]);
  });

  it("hides plain assistant text even after completed runs and shows only send_message replies", () => {
    const local = [
      userMessage(baseFields("u1", 1), "오늘 일정 알려줘"),
      assistantMessage(baseFields("a1", 2), "캘린더를 확인하겠습니다."),
      assistantMessage(baseFields("a2", 3), "오늘은 회의가 두 건 있습니다."),
    ];
    expect(bubblesOf(local)).toEqual(["오늘 일정 알려줘"]);

    const turn = { providerTurnId: "turn-2" as ProviderTurnId };
    expect(
      bubblesOf([
        userMessage(baseFields("u1", 1), "배포해 줘"),
        assistantMessage(baseFields("a1", 2), "로그부터 보겠습니다."),
        userMessage(baseFields("u2", 3), "스테이징에만", { inputIntent: "steer" }),
        sendMessage(baseFields("dt1", 4, turn), "스테이징에 배포했습니다.", true),
        assistantMessage(baseFields("a2", 5, turn), "스테이징에 배포했습니다."),
      ]),
    ).toEqual(["배포해 줘", "스테이징에만", "스테이징에 배포했습니다."]);

    const synced = { runId: null };
    expect(
      bubblesOf([
        userMessage(baseFields("bot-sync:1", 1, synced), "다른 Mac에서 보낸 질문", {
          creationSource: "server",
        }),
        assistantMessage(baseFields("bot-sync:2", 2, synced), "다른 Mac에서 한 답"),
        userMessage(baseFields("u2", 3), "이어서 질문"),
        sendMessage(baseFields("dt1", 4), "진행 상황입니다.", false),
        assistantMessage(baseFields("a3", 5), "마지막 답입니다."),
      ]),
    ).toEqual(["다른 Mac에서 보낸 질문", "이어서 질문", "진행 상황입니다."]);

    expect(
      bubblesOf([
        userMessage(baseFields("u3", 1), "확인해 줘"),
        sendMessage(baseFields("dt2", 2, turn), "완료했습니다.", true),
        assistantMessage(baseFields("a4", 3, turn), "별도 일반 텍스트 출력"),
      ]),
    ).toEqual(["확인해 줘", "완료했습니다."]);
  });

  it("merges an error that repeats with no bubble in between into one bubble that counts it", () => {
    const rateLimit = "Claude API rate limit reached. Try again later.";
    const agentPrompt = (id: string, ordinal: number) =>
      userMessage(baseFields(id, ordinal), "하위 스레드 보고", {
        createdBy: "agent",
        creationSource: "mcp",
      });
    const rows = [
      userMessage(baseFields("u1", 1), "상태 알려줘"),
      providerError(baseFields("e1", 2), rateLimit),
      agentPrompt("p1", 3),
      providerError(baseFields("e2", 4), rateLimit),
      agentPrompt("p2", 5),
      providerError(baseFields("e3", 6), rateLimit),
      providerError(baseFields("e4", 7), "Network unreachable.", "provider_error"),
      providerError(baseFields("e5", 8), rateLimit),
      userMessage(baseFields("u2", 9), "다시 해줘"),
      providerError(baseFields("e6", 10), rateLimit),
    ];

    expect(
      deriveBubbles({
        visibleTurnItems: rows.map((item, index) => makeProjectedRow(item, index + 1)),
        optimisticMessages: [],
      }),
    ).toMatchObject([
      { kind: "user", text: "상태 알려줘" },
      { kind: "error", id: "e1", message: rateLimit, tone: "limit", count: 3 },
      { kind: "error", id: "e4", message: "Network unreachable.", tone: "failure", count: 1 },
      { kind: "error", id: "e5", message: rateLimit, tone: "limit", count: 1 },
      { kind: "user", text: "다시 해줘" },
      { kind: "error", id: "e6", message: rateLimit, tone: "limit", count: 1 },
    ]);
  });

  it("shows a scheduled task's prompts as one automation row that lists its runs, and keeps a repeated error merged across them", () => {
    const rateLimit = "Claude API rate limit reached. Try again later.";
    const briefing = ScheduledTaskId.make("task-briefing");
    const weekly = ScheduledTaskId.make("task-weekly");
    const rows = [
      userMessage(baseFields("u1", 1), "상태 알려줘"),
      userMessage(baseFields("s1", 2), "아침 브리핑\n메일과 일정을 요약해 줘.", {
        scheduledTaskId: briefing,
      }),
      providerError(baseFields("e1", 3), rateLimit),
      userMessage(baseFields("p1", 4), "하위 스레드 보고", {
        createdBy: "agent",
        creationSource: "mcp",
      }),
      userMessage(baseFields("s2", 5), "아침 브리핑\n메일과 일정을 요약해 줘.", {
        scheduledTaskId: briefing,
      }),
      providerError(baseFields("e2", 6), rateLimit),
      // Queued behind the run in progress: it gets a row once its own run starts.
      {
        ...userMessage(baseFields("s3", 7), "주간 보고", {
          scheduledTaskId: weekly,
          inputIntent: "queued_turn",
        }),
        status: "pending" as const,
      },
      sendMessage(baseFields("dt1", 8), "브리핑을 보냈습니다.", false),
      userMessage(baseFields("s4", 9), "주간 보고", { scheduledTaskId: weekly }),
    ];

    expect(
      deriveBubbles({
        visibleTurnItems: rows.map((item, index) => makeProjectedRow(item, index + 1)),
        optimisticMessages: [],
      }),
    ).toMatchObject([
      { kind: "user", text: "상태 알려줘" },
      {
        kind: "automation",
        id: "s1",
        runs: [
          { id: "s1", scheduledTaskId: briefing, summary: "아침 브리핑" },
          { id: "s2", scheduledTaskId: briefing, summary: "아침 브리핑" },
        ],
      },
      { kind: "error", id: "e1", message: rateLimit, count: 2 },
      { kind: "assistant", text: "브리핑을 보냈습니다." },
      { kind: "automation", id: "s4", runs: [{ id: "s4", summary: "주간 보고" }] },
    ]);
  });

  it("keeps a message's attachments and records, so image references in its text draw as chips and its images as tiles", () => {
    const images = ["before.png", "after.png", "diff.png"].map((name, index) => ({
      type: "image" as const,
      id: ChatAttachmentId.make(`att-${index}`),
      name,
      mimeType: "image/png",
      sizeBytes: 1024,
    }));
    const records = images.map((attachment) =>
      attachmentContextRecord({ attachment, attachmentId: attachment.id }),
    );
    const [before, after, diff] = records.map(formatComposerContextReference);
    const text = `Compare ${before} with ${after}, then check ${diff} too.`;
    const [bubble] = deriveBubbles({
      visibleTurnItems: [
        makeProjectedRow(
          {
            ...userMessage(baseFields("u1", 1), text),
            attachments: images,
            context: { version: 1, records },
          } as OrchestrationV2TurnItem,
          1,
        ),
      ],
      optimisticMessages: [],
    });
    if (bubble?.kind !== "user") throw new Error("expected a user bubble");

    // What the main timeline's row and the floating bubble both draw from.
    const { resolvedContext, attachmentReferences, regularImages, unchippedFiles } =
      resolveUserMessageAttachments({
        text: bubble.text,
        context: bubble.context,
        userImages: bubble.attachments.filter(isImageAttachment),
        otherUserFiles: partitionUserMessageFiles(bubble.attachments).otherUserFiles,
      });
    expect(attachmentReferences.map((reference) => reference.attachmentId)).toEqual(
      images.map((image) => image.id),
    );
    expect(
      attachmentReferences.every((reference) =>
        resolvedContext.recordsById.has(reference.contextId),
      ),
    ).toBe(true);
    expect(regularImages.map((image) => image.name)).toEqual(images.map((image) => image.name));
    expect(unchippedFiles).toEqual([]);
  });

  it("holds a sent bubble's local image previews only until the server's copies have addresses", () => {
    const local = ["blob:first", null, "blob:third"];
    const pending = heldLocalImagePreviews({ held: null, pending: local, server: [] });
    expect(pending).toEqual(local);
    expect(heldLocalImagePreviews({ held: pending, pending: [...local], server: [] })).toBe(
      pending,
    );

    const sent = heldLocalImagePreviews({
      held: pending,
      pending: null,
      server: ["/api/assets/first", "/api/assets/second", null],
    });
    expect(sent).toBe(pending);
    // The sender revokes the previews once these copies load, so the bubble lets go of them here.
    expect(
      heldLocalImagePreviews({
        held: sent,
        pending: null,
        server: ["/api/assets/first", null, "/api/assets/third"],
      }),
    ).toBeNull();
  });

  it("triggers upward infinite scroll near top and preserves scroll position when older turns prepend", () => {
    expect(
      shouldAutoLoadEarlierFloatingBotHistory({
        scrollTop: 90,
        hasMoreHistory: true,
        loading: false,
        hasError: false,
      }),
    ).toBe(true);
    expect(
      shouldAutoLoadEarlierFloatingBotHistory({
        scrollTop: 260,
        hasMoreHistory: true,
        loading: false,
        hasError: false,
      }),
    ).toBe(false);
    expect(
      shouldAutoLoadEarlierFloatingBotHistory({
        scrollTop: 20,
        hasMoreHistory: true,
        loading: true,
        hasError: false,
      }),
    ).toBe(false);
    expect(computePreservedUpwardScrollTop(420, 48, 960)).toBe(588);
  });

  it("matches delivery status to the exact assistant bubble or same-run send_message bubble", () => {
    const matches = matchesFromThreadDeliveryStatusRuleIds(
      ["merged"],
      DEFAULT_THREAD_DELIVERY_STATUS_RULES,
    );
    const run1 = RunId.make("run-exact");
    const run2 = RunId.make("run-sent");
    const turn1 = "turn-exact" as ProviderTurnId;
    const visibleTurnItems = [
      makeProjectedRow(userMessage(baseFields("u1", 1, { runId: run1 }), "Merge it"), 0),
      makeProjectedRow(
        sendMessage(baseFields("s1", 2, { runId: run1, providerTurnId: turn1 }), "Merged.", true),
        1,
      ),
      makeProjectedRow(
        assistantMessage(baseFields("a1", 3, { runId: run1, providerTurnId: turn1 }), "Merged."),
        2,
      ),
      makeProjectedRow(userMessage(baseFields("u2", 4, { runId: run2 }), "Deploy it"), 3),
      makeProjectedRow(sendMessage(baseFields("s2", 5, { runId: run2 }), "Deployed.", true), 4),
      makeProjectedRow(assistantMessage(baseFields("a2", 6, { runId: run2 }), "Sent."), 5),
    ];
    const bubbles = deriveBubbles({
      visibleTurnItems,
      optimisticMessages: [],
    });

    expect(
      resolveFloatingBotDeliveryStatusBubbleId({
        bubbles,
        visibleTurnItems,
        deliveryStatus: {
          matches,
          messageId: MessageId.make("m-a1"),
          evaluatedAt: "2026-12-20T00:00:00.000Z",
        },
      }),
    ).toBe("a1");

    expect(
      resolveFloatingBotDeliveryStatusBubbleId({
        bubbles,
        visibleTurnItems,
        deliveryStatus: {
          matches,
          messageId: MessageId.make("m-a2"),
          evaluatedAt: "2026-12-20T00:00:00.000Z",
        },
      }),
    ).toBe("s2");

    expect(
      resolveFloatingBotDeliveryStatusBubbleId({
        bubbles,
        visibleTurnItems,
        deliveryStatus: {
          matches: [],
          messageId: MessageId.make("m-a2"),
          evaluatedAt: "2026-12-20T00:00:00.000Z",
        },
      }),
    ).toBeNull();
  });

  it("keeps every bubble in its group while others arrive, leave or take a place, and builds the groups nearest to the view first", () => {
    const bubble = (id: string): FloatingBotBubble => ({
      kind: "error",
      id,
      message: "",
      tone: "failure",
      count: 1,
      createdAt: "2026-12-18T12:00:00.000Z",
    });
    const all = Array.from({ length: 200 }, (_, index) => bubble(`b${index}`));
    const keysOf = (groups: ReadonlyArray<FloatingBotBubbleGroup>) =>
      new Map(groups.flatMap(({ key, bubbles }) => bubbles.map(({ id }) => [id, key] as const)));
    const shows = (
      groups: ReadonlyArray<FloatingBotBubbleGroup>,
      bubbles: ReadonlyArray<FloatingBotBubble>,
    ) => {
      expect(groups.flatMap((group) => group.bubbles)).toEqual(bubbles);
      expect(new Set(groups.map(({ key }) => key)).size).toBe(groups.length);
    };

    const opened = groupFloatingBotBubbles([], all.slice(50, 160), "b90");
    shows(opened, all.slice(50, 160));
    const atOnce = (groups: ReadonlyArray<FloatingBotBubbleGroup>) =>
      groups.flatMap((group) => (group.atOnce ? group.bubbles.map(({ id }) => id) : []));
    expect(atOnce(opened)).toEqual(
      [...all.slice(82, 114), ...all.slice(138, 160)].map(({ id }) => id),
    );
    expect(groupFloatingBotBubbles(opened, all.slice(50, 160), "b90")).toBe(opened);
    // What loads around a single bubble leaves it a group of its own.
    const single = groupFloatingBotBubbles([], all.slice(159, 160));
    expect(atOnce(groupFloatingBotBubbles(single, all.slice(50, 160)))).toHaveLength(22);

    // Older history arrives in two pages with a gap between them, and new messages at the end.
    const settled = bubble("settled");
    const later = [
      ...all.slice(0, 20),
      ...all.slice(30, 60),
      ...all.slice(60, 159),
      settled,
      ...all.slice(160, 200),
    ];
    const grown = groupFloatingBotBubbles(opened, later, "b90");
    shows(grown, later);
    const before = keysOf(opened);
    const after = keysOf(grown);
    for (const { id } of all.slice(50, 159)) expect(after.get(id)).toBe(before.get(id));
    // Apart from the three that were the newest, whose place among the newest is taken.
    expect(grown.filter((group) => opened.includes(group))).toEqual(opened.slice(0, -3));
    expect(grown.at(0)?.atOnce).toBe(false);
    expect(grown.at(-1)?.atOnce).toBe(true);
    // A jump to an older message puts it in the page at once, and what was there stays.
    const jumped = groupFloatingBotBubbles(grown, later, "b10");
    expect(atOnce(jumped)).toEqual(expect.arrayContaining(["b10", ...atOnce(opened).slice(0, -1)]));

    const filled = [...later.slice(0, 20), ...all.slice(20, 30), ...later.slice(20)];
    const whole = groupFloatingBotBubbles(grown, filled, "b90");
    shows(whole, filled);
    for (const { id } of later) expect(keysOf(whole).get(id)).toBe(after.get(id));

    const waiting = whole.flatMap(({ atOnce }, index) => (atOnce ? [] : [index]));
    const order: number[] = [];
    let turns: FloatingBotGroupTurns = new Map();
    const stages = () => whole.map((group) => floatingBotGroupStage(group, turns));
    while (stages().some((stage) => stage !== "built")) {
      turns = takeFloatingBotGroupTurn(turns, whole, waiting[2]!);
      if (stages().includes("hidden")) order.push(stages().indexOf("hidden"));
    }
    expect(order.slice(0, 3)).toEqual([waiting[2], waiting[3], waiting[1]]);
    expect(order.toSorted((left, right) => left - right)).toEqual(waiting);
  });

  it("carries completion timestamps on assistant replies and updates merged error timestamps", () => {
    const startedAt = DateTime.makeUnsafe("2026-12-18T12:00:00.000Z");
    const finishedAt = DateTime.makeUnsafe("2026-12-18T12:02:30.000Z");
    const laterErrorAt = DateTime.makeUnsafe("2026-12-18T12:05:00.000Z");
    const turn = { providerTurnId: "turn-timestamps" as ProviderTurnId };
    const rows: OrchestrationV2TurnItem[] = [
      userMessage(
        { ...baseFields("u1", 1, turn), startedAt, updatedAt: startedAt },
        "Check status",
      ),
      sendMessage(
        { ...baseFields("s1", 2, turn), startedAt, updatedAt: startedAt },
        "All good.",
        true,
      ),
      assistantMessage(
        { ...baseFields("a1", 3, turn), startedAt, updatedAt: finishedAt },
        "All good.",
      ),
      providerError({ ...baseFields("e1", 4), startedAt, updatedAt: startedAt }, "Rate limited"),
      providerError(
        { ...baseFields("e2", 5), startedAt: laterErrorAt, updatedAt: laterErrorAt },
        "Rate limited",
      ),
    ];

    const bubbles = deriveBubbles({
      visibleTurnItems: rows.map((item, index) => makeProjectedRow(item, index + 1)),
      optimisticMessages: [],
    });

    expect(bubbles).toMatchObject([
      { kind: "user", createdAt: "2026-12-18T12:00:00.000Z" },
      { kind: "assistant", createdAt: "2026-12-18T12:02:30.000Z" },
      { kind: "error", count: 2, createdAt: "2026-12-18T12:05:00.000Z" },
    ]);
  });
});
