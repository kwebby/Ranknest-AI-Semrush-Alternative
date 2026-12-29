"use client";

import { useCallback, useRef, useState } from "react";
import { runsOfBundle, type AiAnalysis, type AiAnswer, type AiBundle, type AiModel, type AiRun, type ProviderId, type RunRequest } from "./model";
import type { AnalysisStatus } from "./Analysis";

/**
 * Asks the assistants, then compares their answers and saves the run.
 *
 * All requests fire in parallel and each answer shows as it arrives, so a slow assistant never holds up
 * the others. The bundle (answers + analysis) is saved to history after the analysis resolves.
 *
 * SPENDING: `run` is the only thing here that spends: one paid request for each assistant, then the
 * comparison, which uses the user's AI model. The page calls it only from Search, after its price
 * question. Nothing calls it when the page opens. Showing a saved run makes no request at all.
 *
 * A saved run can be opened while another is still being asked. That one carries on and is saved as
 * usual, but it no longer changes what's on screen.
 */
export function useAiResponses(
  onSaved: (id: string) => void,
  /** The selected property: null for none, undefined while it isn't known yet. */
  property?: string | null,
  /** Saving failed: where the server keeps the paid answers (null: it couldn't), and their prompt. */
  onNotSaved?: (kept: { id: string; onDisk: boolean } | null, prompt: string) => void,
) {
  // The newest, so a run started now is saved for the property selected now.
  const site = useRef(property);
  site.current = property;
  const notSaved = useRef(onNotSaved);
  notSaved.current = onNotSaved;
  const [runs, setRuns] = useState<AiRun[]>([]);
  const [prompt, setPrompt] = useState("");
  const [running, setRunning] = useState(false);
  const [analysis, setAnalysis] = useState<AiAnalysis | null>(null);
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus>("idle");
  const [models, setModels] = useState<Record<string, AiModel[]>>({});
  const [modelsLoading, setModelsLoading] = useState<Record<string, boolean>>({});
  /** DataForSEO isn't set up, so Search shows sample answers and costs nothing. */
  const [samples, setSamples] = useState(false);
  /** Which run or saved run is on screen. Only the newest may change it. */
  const screen = useRef(0);

  const loadModels = useCallback(async (provider: ProviderId, refresh = false) => {
    setModelsLoading((prev) => ({ ...prev, [provider]: true }));
    try {
      const res = await fetch(`/api/geo/ai-responses/models?provider=${provider}${refresh ? "&refresh=1" : ""}`, {
        cache: "no-store",
      });
      const json = await res.json();
      const list: AiModel[] = Array.isArray(json.models) ? json.models : [];
      setModels((prev) => ({ ...prev, [provider]: list }));
      // With a message, it's only that the list couldn't be read: an answer still costs money.
      setSamples(!!json.demo && !json.message);
      // The route's default: the cheapest web-searching model (never just the first listed, often Opus).
      const def = typeof json.default === "string" && list.some((m) => m.name === json.default) ? (json.default as string) : (list[0]?.name ?? "");
      return { list, def };
    } catch {
      setModels((prev) => ({ ...prev, [provider]: prev[provider] ?? [] }));
      return { list: [] as AiModel[], def: "" };
    } finally {
      setModelsLoading((prev) => ({ ...prev, [provider]: false }));
    }
  }, []);

  const run = useCallback(
    async (input: string, requests: RunRequest[]) => {
      const question = input.trim();
      if (!question || requests.length === 0) return;

      const mine = ++screen.current;
      // Saved for the property selected when it was asked, even if another is picked meanwhile.
      const where = site.current;
      const onScreen = () => mine === screen.current;
      const patch = (provider: ProviderId, changes: Partial<AiRun>) => {
        if (onScreen()) setRuns((prev) => prev.map((r) => (r.provider === provider ? { ...r, ...changes } : r)));
      };

      setPrompt(question);
      setRunning(true);
      setAnalysis(null);
      setAnalysisStatus("idle");
      setRuns(requests.map((r) => ({ provider: r.provider, model: r.model, status: "loading" })));

      const answers: (AiAnswer | null)[] = Array(requests.length).fill(null);
      let anyDemo = false;
      const samples = new Set<number>();

      await Promise.all(
        requests.map(async (request, i) => {
          try {
            const res = await fetch("/api/geo/ai-responses", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                provider: request.provider,
                model: request.model,
                prompt: question,
                webSearch: request.webSearch,
                ...(request.market ? { location: request.market.location, language: request.market.language, device: request.market.device } : {}),
              }),
            });
            const json = await res.json();
            if (json.error || !json.answer) {
              patch(request.provider, { status: "error", error: json.error ?? "fetch_failed", message: typeof json.message === "string" ? json.message : undefined });
              return;
            }
            // Google AI Mode can answer with nothing at all (no answer for that query): said so, not shown blank.
            if (!String(json.answer.answer ?? "").trim()) {
              patch(request.provider, { status: "error", error: "no_answer" });
              return;
            }
            answers[i] = json.answer as AiAnswer;
            if (json.demo) {
              anyDemo = true;
              samples.add(i);
            }
            patch(request.provider, { status: "done", answer: json.answer, demo: !!json.demo });
          } catch {
            patch(request.provider, { status: "error", error: "fetch_failed" });
          }
        }),
      );
      if (onScreen()) setRunning(false);

      const settled = answers.filter((a): a is AiAnswer => a != null);
      if (settled.length === 0) return;

      if (onScreen()) setAnalysisStatus("loading");
      let result: AiAnalysis | null = null;
      try {
        const res = await fetch("/api/geo/ai-responses/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: question,
            responses: settled.map((a) => ({ provider: a.provider, answer: a.answer })),
            demo: anyDemo,
          }),
        });
        result = (await res.json()).analysis ?? null;
      } catch {
        result = null;
      }

      if (onScreen()) {
        setAnalysis(result);
        setAnalysisStatus("done");
      }

      // Sample answers are never saved: History has no label for them, so a made-up answer would look
      // like one a model really gave, with its made-up cost shown as charged. With any sample, the
      // comparison is a sample too.
      const real = answers.filter((a, i): a is AiAnswer => a != null && !samples.has(i));
      if (real.length === 0) return;

      void fetch("/api/geo/ai-responses/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bundle: { prompt: question, createdAt: new Date().toISOString(), answers: real, analysis: anyDemo ? null : result },
          ...(where === undefined ? {} : { property: where }),
        }),
      })
        .then((r) => r.json())
        .then((json) => {
          if (json?.id) {
            if (onScreen()) onSaved(json.id);
          } else if (json && "unsaved" in json) notSaved.current?.(json.unsaved ?? null, question);
        })
        .catch(() => {});
    },
    [onSaved],
  );

  const showBundle = useCallback((bundle: AiBundle) => {
    screen.current += 1;
    setPrompt(bundle.prompt);
    setRunning(false);
    setRuns(runsOfBundle(bundle));
    setAnalysis(bundle.analysis ?? null);
    setAnalysisStatus("done");
  }, []);

  return { runs, prompt, running, analysis, analysisStatus, models, modelsLoading, samples, loadModels, run, showBundle };
}
