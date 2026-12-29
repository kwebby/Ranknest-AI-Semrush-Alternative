"use client";

import { CircleCheck, ExternalLink, RefreshCw, SquareTerminal } from "lucide-react";
import type { ClaudePlanStatus } from "@/lib/ai/plans/types";
import { Button, Note } from "../ui";
import { openOutside } from "./browser";
import { CLAUDE_INSTALL_URL, claudeView, planModelOptions } from "./logic";
import { BodySkeleton, ModelSelect, useFocusRescue } from "./parts";
import { checkClaude, dismissNotice, lookForClaude, openClaudeSignIn, usePlansState } from "./store";

/**
 * "My Claude plan": the user's own Claude Code on this Mac (found, never bundled). Terminal
 * opens it so they sign in on Anthropic's own screen — RanknestAI never sees or stores that
 * login — and "Check sign-in" confirms it. The states and
 * buttons: not installed → How to install + Look again; installed → Open Terminal + Check;
 * not signed in → the same, Terminal first; ready → Check and the model.
 */

export function ClaudePlanBody({
  status,
  loadError,
  active,
  model,
  onModel,
  onUse,
}: {
  status: ClaudePlanStatus | null;
  loadError: string | null;
  active: boolean;
  model: string;
  onModel: (id: string) => void;
  onUse: () => void;
}) {
  const s = usePlansState();
  const localError = s.actionError?.source === "claude" ? s.actionError.message : null;
  const notice = s.notice?.source === "claude" ? s.notice.message : null;
  const busy = s.busy;
  // A busy button is disabled (focus drops to <body>) and Check can change the face: keep focus here.
  const focusRef = useFocusRescue<HTMLDivElement>(`${status?.state ?? ""}:${busy ?? ""}:${notice ? 1 : 0}`);
  if (!status) return loadError ? null : <BodySkeleton />;
  const view = claudeView(status, localError);
  const other = (mine: typeof busy) => busy !== null && busy !== mine;
  const { options } = planModelOptions("claude", s.models.claude ?? null, model);

  return (
    <div ref={focusRef} className="space-y-2.5">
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
        </Note>
      )}
      {view.message && <Note tone={view.messageIsError ? "error" : "warn"}>{view.message}</Note>}
      {view.detail && (
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-ink2">
          {view.state === "ready" && <CircleCheck className="size-3.5 shrink-0 text-acc-ink" aria-hidden />}
          <span className="truncate font-mono" title={view.detail}>
            {view.detail}
          </span>
        </div>
      )}
      {(view.showInstall || view.showLookAgain || view.showTerminal || view.showCheck) && (
        <div className="flex flex-wrap items-center gap-2">
          {view.showInstall && (
            <Button size="sm" variant="primary" data-focus-key="install" onClick={() => openOutside(CLAUDE_INSTALL_URL)}>
              How to install <ExternalLink aria-hidden />
            </Button>
          )}
          {view.showLookAgain && (
            <Button
              size="sm"
              variant="quiet"
              data-focus-key="look"
              busy={busy === "look"}
              disabled={other("look")}
              onClick={() => void lookForClaude()}
            >
              <RefreshCw aria-hidden /> Look again
            </Button>
          )}
          {view.showTerminal && (
            <Button
              size="sm"
              variant={view.terminalPrimary ? "primary" : "secondary"}
              data-focus-key="terminal"
              busy={busy === "terminal"}
              disabled={other("terminal")}
              onClick={() => void openClaudeSignIn()}
            >
              <SquareTerminal aria-hidden /> Open Terminal to sign in
            </Button>
          )}
          {view.showCheck && (
            <Button
              size="sm"
              variant={view.showTerminal ? "quiet" : "secondary"}
              data-focus-key="check"
              busy={busy === "check"}
              disabled={other("check")}
              onClick={() => void checkClaude()}
            >
              Check sign-in
            </Button>
          )}
          {view.showCheck && (
            <span className="text-[11px] text-ink2">May use one tiny request of your plan.</span>
          )}
        </div>
      )}
      {s.terminalOpened && view.showTerminal && (
        <p className="text-[11px] leading-4 text-ink2">
          Sign in there when Claude Code asks (or type /login). Then type /exit and choose Check sign-in.
        </p>
      )}
      {active && view.showModel && (
        <ModelSelect
          label="My Claude plan model"
          value={options.some((o) => o.value === model) ? model : "default"}
          options={options}
          onChange={onModel}
        />
      )}
    </div>
  );
}
