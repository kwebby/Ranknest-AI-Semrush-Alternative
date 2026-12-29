"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ExternalLink, LogOut } from "lucide-react";
import type { ChatGptPlanStatus } from "@/lib/ai/plans/types";
import { Button, Note } from "../ui";
import { openOutside } from "./browser";
import { chatGptView, codeCountdown, planModelOptions, spokenCode } from "./logic";
import { BodySkeleton, CopyAction, ModelSelect, Waiting, useFocusRescue } from "./parts";
import {
  cancelChatGptSignIn,
  dismissNotice,
  loadPlanModels,
  signInChatGpt,
  signOutChatGpt,
  usePlansState,
} from "./store";

/**
 * "My ChatGPT plan": sign in on OpenAI's own page — in the browser (a loopback on this computer
 * receives the answer) or with a short code — then who is signed in, the plan's model and Sign
 * out. It has four faces: signed out · browser pending ·
 * device code · signed in.
 */

function useNow(active: boolean, ms = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return now;
}

function DeviceCode({ userCode, url, expiresAt }: { userCode: string; url: string; expiresAt: string | null }) {
  const { busy } = usePlansState();
  const now = useNow(!!expiresAt);
  const countdown = codeCountdown(expiresAt, now);
  return (
    <>
      <p className="text-xs text-ink">Enter this code on OpenAI&rsquo;s page:</p>
      <div className="flex flex-wrap items-center gap-2">
        <code
          aria-hidden
          className="select-all rounded-md border border-line bg-panel px-2.5 py-1.5 font-mono text-base font-semibold tracking-[0.125em] text-ink"
        >
          {userCode}
        </code>
        {/* The spoken code is in the body's live region (ChatGptPlanBody), so it is announced when it appears. */}
        <CopyAction text={userCode} what="code" main />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {url && (
          <Button size="sm" variant="primary" onClick={() => openOutside(url)}>
            Open OpenAI&rsquo;s page <ExternalLink aria-hidden />
          </Button>
        )}
        <Button
          size="sm"
          variant="quiet"
          data-focus-key="cancel"
          busy={busy === "cancel"}
          disabled={busy !== null && busy !== "cancel"}
          onClick={() => void cancelChatGptSignIn()}
        >
          Cancel
        </Button>
        {countdown && <span className="text-[11px] text-ink2">{countdown}</span>}
      </div>
      <Waiting>Waiting for you to approve it on OpenAI&rsquo;s page…</Waiting>
    </>
  );
}

export function ChatGptPlanBody({
  status,
  loadError,
  active,
  model,
  onModel,
  onUse,
}: {
  status: ChatGptPlanStatus | null;
  loadError: string | null;
  /** AI runs on this plan now: the model picker shows. */
  active: boolean;
  /** AI_MODEL as the plan reads it ("default" or a bare id). */
  model: string;
  onModel: (id: string) => void;
  /** "Use it for AI" after a sign-in while another source is in use. */
  onUse: () => void;
}) {
  const s = usePlansState();
  const localError = s.actionError?.source === "chatgpt" ? s.actionError : null;
  const notice = s.notice?.source === "chatgpt" ? s.notice.message : null;
  const models = s.models.chatgpt ?? null;
  const view = status ? chatGptView(status, localError) : null;
  const busy = s.busy;
  // Sign in, Cancel and Sign out swap the face under the button that had focus: keep it in here.
  const focusRef = useFocusRescue<HTMLDivElement>(`${view?.kind ?? ""}:${busy ?? ""}:${notice ? 1 : 0}`);

  if (!status || !view) return loadError ? null : <BodySkeleton />;

  // Announced when a face appears (a live region that stays in place across faces).
  const announce =
    view.kind === "device"
      ? `Enter this code on OpenAI’s page. Code: ${spokenCode(view.userCode)}`
      : view.kind === "browser"
        ? "Finish signing in on OpenAI’s page."
        : "";
  const wrap = (face: ReactNode) => (
    <div ref={focusRef} className="space-y-2.5">
      {face}
      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>
    </div>
  );

  if (view.kind === "browser")
    return wrap(
      <>
        <Waiting>Finish signing in on OpenAI&rsquo;s page…</Waiting>
        <div className="flex flex-wrap items-center gap-2">
          {view.url && <CopyAction text={view.url} what="link" main />}
          <Button
            size="sm"
            variant="quiet"
            data-focus-key="cancel"
            data-autofocus={view.url ? undefined : true}
            busy={busy === "cancel"}
            disabled={busy !== null && busy !== "cancel"}
            onClick={() => void cancelChatGptSignIn()}
          >
            Cancel
          </Button>
        </div>
        {view.url && (
          <p className="text-[11px] leading-4 text-ink2">
            If the page didn&rsquo;t open,{" "}
            <button
              type="button"
              onClick={() => openOutside(view.url)}
              className="cursor-pointer rounded font-medium text-acc-ink underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-acc"
            >
              open it again
            </button>{" "}
            or copy the link into your browser.
          </p>
        )}
      </>,
    );

  if (view.kind === "device") return wrap(<DeviceCode userCode={view.userCode} url={view.url} expiresAt={view.expiresAt} />);

  if (view.kind === "signed-in") {
    const { options, builtIn } = planModelOptions("chatgpt", models, model);
    return wrap(
      <>
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 truncate text-xs font-medium text-ink" title={view.account}>
            {view.account}
          </span>
          <Button
            size="sm"
            variant="quiet"
            data-focus-key="sign-out"
            busy={busy === "sign-out"}
            disabled={busy !== null && busy !== "sign-out"}
            onClick={() => void signOutChatGpt()}
          >
            <LogOut aria-hidden /> Sign out
          </Button>
        </div>
        {notice && (
          <Note
            tone="success"
            action={
              !active ? (
                <Button size="sm" variant="primary" data-autofocus onClick={onUse}>
                  Use it for AI
                </Button>
              ) : (
                <Button size="sm" variant="quiet" data-autofocus onClick={dismissNotice}>
                  OK
                </Button>
              )
            }
          >
            {notice}
            {active ? " AI runs on it now." : " AI still runs on your current choice until you switch."}
          </Note>
        )}
        {view.error && <Note tone="error">{view.error}</Note>}
        {view.note && <Note tone="info">{view.note}</Note>}
        {active && (
          <>
            <ModelSelect
              label="My ChatGPT plan model"
              value={options.some((o) => o.value === model) ? model : "default"}
              options={options}
              onChange={onModel}
              onRefresh={() => void loadPlanModels("chatgpt", true)}
              refreshing={!!s.modelsLoading.chatgpt}
            />
            {s.modelsError.chatgpt && (
              <Note tone="info">Your plan&rsquo;s model list couldn&rsquo;t be read: {s.modelsError.chatgpt}</Note>
            )}
            {builtIn && (
              <Note tone="info">
                Your plan&rsquo;s model list couldn&rsquo;t be read, so these are built-in names that may not be on your
                plan.
              </Note>
            )}
          </>
        )}
      </>,
    );
  }

  // Signed out, or the last sign-in failed.
  return wrap(
    <>
      {notice && <Note tone="success">{notice}</Note>}
      {view.error && <Note tone="error">{view.error}</Note>}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={view.portBusy ? "secondary" : "primary"}
          data-focus-key="sign-in-browser"
          data-autofocus={view.portBusy ? undefined : true}
          busy={busy === "sign-in-browser"}
          disabled={busy !== null && busy !== "sign-in-browser"}
          onClick={() => void signInChatGpt("browser")}
        >
          Sign in with browser <ExternalLink aria-hidden />
        </Button>
        <Button
          size="sm"
          variant={view.portBusy ? "primary" : "quiet"}
          data-focus-key="sign-in-device"
          data-autofocus={view.portBusy ? true : undefined}
          busy={busy === "sign-in-device"}
          disabled={busy !== null && busy !== "sign-in-device"}
          onClick={() => void signInChatGpt("device")}
        >
          Use a code instead
        </Button>
      </div>
      {view.portBusy && (
        <p className="text-[11px] leading-4 text-ink2">
          Another app is using the sign-in port on this computer (often a running Codex sign-in). A code works without it.
        </p>
      )}
    </>,
  );
}
