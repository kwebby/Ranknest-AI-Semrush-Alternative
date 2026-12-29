// The notification layer's decisions (components/notifications/logic.ts): what is on screen after a
// poll, the three-toast stack, which notifications get a system notification (once per browser,
// bounded), when the permission is asked (once, never after a no), the poll back-off, which links
// "Open" follows, and the words toasts and system notifications use.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { NotificationRecord } from "@/lib/schedule/types";

const L = await import("../logic");

let n = 0;
function note(over: Partial<NotificationRecord> = {}): NotificationRecord {
  n++;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    kind: "reminder",
    tone: "info",
    title: `Note ${n}`,
    body: "Reminder for Mon 12 Oct 2026, 09:00",
    href: "/dashboard/planner?view=day&date=2026-10-12",
    property: "sc-domain:kelmio.example",
    scheduleId: null,
    dueAt: new Date(Date.UTC(2026, 9, 12, 9, n)).toISOString(),
    createdAt: new Date(Date.UTC(2026, 9, 12, 9, n)).toISOString(),
    readAt: null,
    ...over,
  };
}

describe("the toast stack", () => {
  it("shows the server's unread list, newest first, minus what was dismissed here", () => {
    const a = note();
    const b = note();
    const c = note({ readAt: "2026-10-12T10:00:00.000Z" });
    const d = note();
    const shown = L.visibleNotifications([a, b, c, d, b], new Set([d.id]));
    assert.deepEqual(shown.map((x) => x.id), [b.id, a.id], "read and dismissed ones go; a duplicate shows once; newest first");
  });

  it("a notification read in another window disappears on the next poll (the server list is the truth)", () => {
    const a = note();
    const b = note();
    const first = L.visibleNotifications([a, b], new Set());
    assert.equal(first.length, 2);
    const next = L.visibleNotifications([b], new Set());
    assert.deepEqual(next.map((x) => x.id), [b.id]);
  });

  it("stacks at most three and counts the rest", () => {
    const list = [note(), note(), note(), note(), note()];
    const { visible, hidden } = L.stackOf(list);
    assert.equal(visible.length, 3);
    assert.equal(hidden, 2);
    assert.deepEqual(L.stackOf(list.slice(0, 2)), { visible: list.slice(0, 2), hidden: 0 });
  });
});

describe("system notifications", () => {
  it("are shown once per notification, and the memory stays bounded", () => {
    const a = note();
    const b = note();
    const first = L.freshForSystem([a, b], []);
    assert.deepEqual(first.notify.map((x) => x.id), [a.id, b.id]);
    const again = L.freshForSystem([a, b], first.shown);
    assert.equal(again.notify.length, 0, "a reload or the next poll never repeats one");
    const c = note();
    const third = L.freshForSystem([a, b, c], again.shown);
    assert.deepEqual(third.notify.map((x) => x.id), [c.id]);

    const many = Array.from({ length: 10 }, () => note());
    const capped = L.freshForSystem(many, ["old-1", "old-2"], 5);
    assert.equal(capped.shown.length, 5);
    assert.deepEqual(capped.shown, many.slice(-5).map((x) => x.id), "the newest ids are the ones kept");
  });

  it("asks for the permission once, never after a no, and shows only when granted", () => {
    assert.equal(L.permissionStep("granted", false), "show");
    assert.equal(L.permissionStep("granted", true), "show");
    assert.equal(L.permissionStep("default", false), "ask");
    assert.equal(L.permissionStep("default", true), "skip", "asked before and the prompt was closed: not asked again");
    assert.equal(L.permissionStep("denied", false), "skip");
    assert.equal(L.permissionStep("unsupported", false), "skip");
  });

  it("says what it is: a reminder by its text, a task by its result", () => {
    assert.deepEqual(L.systemText({ kind: "reminder", tone: "info", title: "Call Ana about the launch", body: "Reminder for …" }), {
      title: "Reminder — RanknestAI",
      body: "Call Ana about the launch",
    });
    const task = L.systemText({ kind: "task", tone: "success", title: "Site audit of kelmio.example finished", body: "Health 82 · 148 pages" });
    assert.deepEqual(task, { title: "Site audit of kelmio.example finished", body: "Health 82 · 148 pages" });
    assert.ok(L.systemText({ kind: "reminder", tone: "info", title: "x".repeat(400), body: "" }).body.length <= 180);
  });
});

describe("polling and links", () => {
  it("polls every minute, backing off to five minutes while the server does not answer", () => {
    assert.equal(L.pollDelay(0), 60_000);
    assert.equal(L.pollDelay(1), 120_000);
    assert.equal(L.pollDelay(2), 240_000);
    assert.equal(L.pollDelay(3), 300_000);
    assert.equal(L.pollDelay(50), 300_000);
  });

  it("Open follows in-app paths only", () => {
    assert.equal(L.openHref({ href: "/seo/audit/abc" }), "/seo/audit/abc");
    for (const bad of ["https://evil.example/", "//evil.example", "/\\evil.example", "javascript:alert(1)", null]) {
      assert.equal(L.openHref({ href: bad }), null, String(bad));
    }
  });

  it("labels: kind, failure and how long ago", () => {
    assert.equal(L.kindLabel({ kind: "reminder", tone: "info" }), "Reminder");
    assert.equal(L.kindLabel({ kind: "task", tone: "success" }), "Scheduled task");
    assert.equal(L.kindLabel({ kind: "task", tone: "error" }), "Scheduled task failed");
    const now = Date.UTC(2026, 9, 12, 12, 0);
    assert.equal(L.ago(new Date(now - 20_000).toISOString(), now), "just now");
    assert.equal(L.ago(new Date(now - 5 * 60_000).toISOString(), now), "5 min ago");
    assert.equal(L.ago(new Date(now - 3 * 3600_000).toISOString(), now), "3 h ago");
    assert.equal(L.ago(new Date(now - 2 * 86_400_000).toISOString(), now), "2 days ago");
  });
});
