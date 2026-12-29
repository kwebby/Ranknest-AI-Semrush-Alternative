"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { Info, TriangleAlert } from "lucide-react";
import { plansApi, type AiSourceId } from "../api";
import { CLAUDE_CHAT_LINE, isPlanSource, normaliseSource, planBlockedMessage, planChatModels } from "./logic";
import { loadPlanModels, refreshPlans, refreshPlansIfStale, usePlansState, watchSignIn } from "./store";

/**
 * What the chats (AI Chat, the mini chat) need from "Where AI runs": the active source, its model
 * list in the chat picker's shape, and the one plain line a plan needs — the Claude plan's "no live
 * tools", or why the chosen plan can't answer right now.
 */

/** A row of the chat model picker (components/aichat/types.ts ChatModel). */
export interface SourceModel {
  id: string;
  label?: string;
  reasoning?: boolean;
}

/** AI_PROVIDER (normalised the way the server reads it) and AI_MODEL. */
export async function readAiChoice(): Promise<{ source: AiSourceId; model: string }> {
  const env = await plansApi.env();
  return { source: normaliseSource(env.provider), model: env.model };
}

/**
 * The active source's models for the chat picker: a key source's live catalogue, or a plan's own
 * list with its default first. Never throws: an unreadable list is empty.
 */
export async function listSourceModels(source: AiSourceId, refresh = false): Promise<SourceModel[]> {
  try {
    if (isPlanSource(source)) {
      const list = (await loadPlanModels(source, refresh)) ?? [];
      return planChatModels(source, list).map((m) => ({ id: m.id, label: m.name }));
    }
    const json = (await fetch(`/api/settings/models?provider=${source}`, { cache: "no-store" }).then((r) => r.json())) as {
      models?: { id: string; reasoning?: boolean }[];
    };
    // Shown by id, as the chat always showed a key's models.
    return Array.isArray(json.models) ? json.models.map((m) => ({ id: m.id, reasoning: m.reasoning })) : [];
  } catch {
    return [];
  }
}

/**
 * The line above a chat's composer when AI runs on a plan: the Claude plan's "no live tools", or
 * why the chosen plan can't answer (signed out, not installed). Nothing on a key source.
 */
export function PlanChatNotice({ source, compact = false }: { source: AiSourceId; compact?: boolean }) {
  const { status } = usePlansState();
  const plan = isPlanSource(source);
  const blocked = plan ? planBlockedMessage(source, status) : null;
  const blockedRef = useRef(blocked);
  useEffect(() => {
    blockedRef.current = blocked;
  }, [blocked]);
  useEffect(() => {
    if (plan) refreshPlansIfStale();
  }, [plan, source]);
  // The chats stay mounted across pages, so this line must not go stale once the user fixes the
  // plan elsewhere: poll while a ChatGPT sign-in waits (the Settings card that started it may be
  // gone), and read the status again when the window comes back — at once while the line says the
  // plan is blocked, else only when the last read is old.
  useEffect(() => (source === "chatgpt" ? watchSignIn() : undefined), [source]);
  useEffect(() => {
    if (!plan) return;
    const again = () => {
      if (document.visibilityState === "hidden") return;
      if (blockedRef.current) void refreshPlans();
      else refreshPlansIfStale();
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [plan]);
  if (!plan) return null;
  const text = blocked ?? (source === "claude" ? CLAUDE_CHAT_LINE : null);
  if (!text) return null;
  const Icon = blocked ? TriangleAlert : Info;
  return (
    <div
      role={blocked ? "alert" : "note"}
      data-plan-notice={blocked ? "blocked" : "claude-no-tools"}
      className={`flex items-start gap-2 rounded-lg border bg-raise px-3 py-2 ${compact ? "text-[11px] leading-4" : "text-xs leading-[18px]"} ${
        blocked ? "border-mid text-ink" : "border-line2 text-ink2"
      }`}
    >
      <Icon className={`mt-px size-3.5 shrink-0 ${blocked ? "text-mid" : "text-ink3"}`} aria-hidden />
      <span className="min-w-0 flex-1">
        {text}{" "}
        {blocked && (
          <Link href="/settings/keys" prefetch={false} className="font-medium text-acc-ink underline underline-offset-2">
            Open Settings
          </Link>
        )}
      </span>
    </div>
  );
}
