/**
 * How each kind of Brain node is named in text — chat context lines and the Brain tools AI
 * chat calls. The Brain page has its own richer table (components/brain/palette.ts: icons and
 * colours), which imports React components and so cannot be shared with the server.
 *
 * Pure — safe anywhere.
 */

import type { BrainNodeKind } from "./types";

export const BRAIN_KIND_LABEL: Record<BrainNodeKind, string> = {
  keyword: "Keyword research",
  serp: "SERP analysis",
  backlinks: "Backlink analysis",
  domain: "Competitor analysis",
  audit: "Site audit",
  aivis: "AI visibility",
  brandperf: "Brand performance",
  promptresearch: "Prompt research",
  airesponses: "AI responses",
  llms: "llms.txt",
  chat: "Chat",
  search: "Searched for",
  trend: "Analysed trend",
  draft: "X draft",
  tool: "AI tool call",
  xidea: "X ideas",
  xsource: "X source",
  xsetup: "X setup",
  carousel: "Carousel",
  thumb: "Thumbnail",
  flow: "AI Flow document",
  planner: "Planner page",
  ilinks: "Internal links map",
  kbsync: "Knowledge base sync",
  brandvoice: "Brand Voice",
  report: "Report",
  note: "Remembered note",
  local: "Local business",
  term: "Topic",
  site: "Site",
  page: "Page",
  prompt: "Prompt",
  brand: "Brand",
  property: "Property",
  account: "X account",
};

export const brainKindLabel = (kind: string): string => BRAIN_KIND_LABEL[kind as BrainNodeKind] ?? kind;
