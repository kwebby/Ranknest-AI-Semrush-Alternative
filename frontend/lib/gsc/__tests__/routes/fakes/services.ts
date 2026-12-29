// Stands in for every module the routes use to read, change, file or spend (run.mjs lists them).
import { brainScopeOf } from "@/lib/brain/scope";
import { ledger, spend, touch } from "./ledger";

/** An index the Knowledge Base still has for a site that isn't connected any more. */
export const INDEXED = "sc-domain:indexed.example";
export const FIRST = "sc-domain:first.example";

/* lib/gsc/hourly, lib/gsc/indexation-service, lib/overview/build, lib/ga/report */
export async function getHourlyTraffic(siteUrl: string) {
  touch("getHourlyTraffic", siteUrl);
  return { status: "ok", points: [] };
}
export async function getIndexation(siteUrl: string, opts: { force?: boolean }) {
  touch(opts.force ? "getIndexation (refreshed)" : "getIndexation", siteUrl);
  return { siteUrl };
}
export async function inspectUrls(siteUrl: string) {
  touch("inspectUrls", siteUrl);
  return { report: { siteUrl }, inspected: 0, errors: [] };
}
export async function recommendUrl(siteUrl: string, url: string) {
  touch("recommendUrl", siteUrl);
  return { report: { siteUrl }, page: { url } };
}
export async function buildOverview(siteUrl: string, _range: string, opts: { force?: boolean }) {
  touch(opts.force ? "buildOverview (refreshed)" : "buildOverview", siteUrl);
  return { siteUrl };
}
export async function buildGaReport(siteUrl: string, _range: string, opts: { force?: boolean }) {
  touch(opts.force ? "buildGaReport (refreshed)" : "buildGaReport", siteUrl);
  return { ok: true, siteUrl };
}

/* lib/brain/activity, lib/brain/ingest */
export const recordGscReport = (r: { siteUrl: string }) => touch("recordGscReport", r.siteUrl);
export const recordIndexation = (r: { siteUrl: string }) => touch("recordIndexation", r.siteUrl);
export const recordInspection = (siteUrl: string) => touch("recordInspection", siteUrl);
export const recordRecommendation = (siteUrl: string) => touch("recordRecommendation", siteUrl);
export const recordGaReport = (siteUrl: string) => touch("recordGaReport", siteUrl);
export const recordFlow = (flow: { property: string | null }) => touch("recordFlow", flow.property);
export const forgetFlow = async () => undefined;
export async function forgetKbSync(property: string) {
  touch("forgetKbSync", property);
}
export const recordSearch = (_query: string, opts: { scope: string }) => spend(`recordSearch in ${opts.scope}`);

/* lib/internal-links/store, lib/internal-links/jobs */
export const getAnalysis = async (id: string) => ({ id });
export async function getLatestAnalysis(property: string) {
  touch("getLatestAnalysis", property);
  return { property };
}
export async function listRuns(property?: string) {
  touch("listRuns", property ?? "every site");
  return [{ property }];
}
export function startAnalysis(property: string) {
  touch("startAnalysis", property);
  return "job-1";
}

/* lib/kb/fetch, lib/kb/retrieve, lib/kb/store, lib/kb/jobs */
export async function fetchPage() {
  spend("fetchPage");
  return { ok: true, title: "A page", wordCount: 20, markdown: "Waterproof hiking boots for wet trails and winter hiking with insulated waterproof hiking boots." };
}
export class KbSearchError extends Error {}
export const urlVariants = (url: string) => [url];
export async function searchKnowledgeBase(property: string) {
  touch("searchKnowledgeBase", property);
  return [];
}
export async function getKbStats(property: string) {
  touch("getKbStats", property);
  return { pages: 5, chunks: 9, tokens: 100, lastSync: null };
}
export async function clearKnowledgeBase(property: string) {
  touch("clearKnowledgeBase", property);
  return 5;
}
export const listKbProperties = async () => [{ property: INDEXED }];
export function startKbSync(property: string) {
  touch("startKbSync", property);
  return "job-1";
}
export const getKbSyncJob = () => null;

/* lib/ai/provider, lib/ai/embeddings, lib/ai/web-search, lib/ai/image-models */
export const activeConfig = async () => ({ provider: "openai", model: "m" });
export const isReasoningModel = () => false;
export async function complete(messages: { content: string }[]) {
  spend("complete");
  ledger.prompts.push(messages.map((m) => m.content).join("\n"));
  return "";
}
export async function streamChat({ messages }: { messages: { content: string }[] }) {
  spend("streamChat");
  ledger.prompts.push(messages.map((m) => m.content).join("\n"));
  return { body: new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n').body!, provider: "openai" };
}
export const embeddingSource = async () => "OpenAI";
export const embeddingsConfigured = async () => true;
export const webSearch = async () => null;
export const listImageModels = async () => ({ models: [], openaiConfigured: false, openrouterConfigured: false, stale: false });

/* lib/brand/store: every site has a ready brand, and the first one is the account's only one */
export const listBrains = async () => [{ property: FIRST, status: "ready" }];
export async function getBrandContext(property: string) {
  touch("getBrandContext", property);
  return { name: `Brand of ${property}`, applyVoice: true, applyBanned: false, voice: { summary: `Voice of ${property}`, tone: [], person: "", casing: "", sentenceShape: "", do: [], dont: [] }, bannedWords: [], customWords: [], allowedWords: [] };
}

/* lib/carousels/jobs, lib/carousels/store, lib/llms/jobs, lib/llms/store */
export function startCarouselJob(input: { property: string | null; brand: { property?: string | null } }) {
  touch("startCarouselJob", input.property);
  touch("its brand", input.brand.property);
  return "job-1";
}
export const listCarousels = async () => [];
export function startLlmsJob(input: { siteUrl: string | null; domain: string }, scope: string) {
  touch("startLlmsJob", input.siteUrl);
  spend(`for ${input.domain} in ${scope || "General"}`);
  return "job-1";
}
export const llmsScope = (input: { siteUrl: string | null }, fallback: string) => brainScopeOf(input.siteUrl ?? fallback);

/* lib/flow/store, lib/flow/jobs, lib/flow/generate */
/** Where the saved document is, as the real save works out: a move, else where it was, else the default. */
export const doc = { property: null as string | null, saved: [] as unknown[] };
export async function createFlow(property: string | null) {
  touch("createFlow", property);
  return { id: "f1", seq: 1, property };
}
export async function saveFlow(input: { property?: string | null; defaultProperty?: string | null; nodes: unknown[] }) {
  if (input.property) touch("move to", input.property);
  if (input.defaultProperty) touch("file under", input.defaultProperty);
  doc.property = input.property ?? doc.property ?? input.defaultProperty ?? null;
  doc.saved = input.nodes;
  return { id: "f1", property: doc.property, kept: [], nodes: input.nodes };
}
export async function listFlows(property?: string | null) {
  touch("listFlows", property ?? "every site");
  return [{ property }];
}
export const getFlow = async () => null;
export const getFlowBySeq = async () => null;
export const deleteFlow = async () => undefined;
const job = (name: string) => (input: { property: string | null }) => {
  touch(name, input.property);
  return "job-1";
};
export const startRepurposeJob = job("startRepurposeJob");
export const startOutlineJob = job("startOutlineJob");
export const startGenerateJob = job("startGenerateJob");
export const startResearchJob = () => (spend("startResearchJob"), "job-1");
export const startFactCheckJob = () => (spend("startFactCheckJob"), "job-1");
export const getFlowJob = () => null;
export const LINKED_PAGES_RULE = "";
export const linkedPagesBlock = async () => "";
export const researchBlock = () => "";

/* lib/flow/postImage, lib/flow/postImageNode */
export class PostImageError extends Error {}
export async function createPostImage(input: { property: string | null; brand: string }) {
  touch("createPostImage", input.property);
  if (input.brand.startsWith("brand:")) touch("its brand", input.brand.slice("brand:".length));
  return { image: { url: "/x" }, logoSkipped: false };
}
export async function imageBrands(property: string | null) {
  touch("imageBrands", property);
  return { options: [], default: "none" };
}
export const FLOW_ID_RE = /^f\d$/;
export const NODE_ID_RE = /^n\d$/;
export const imageInFlight = () => false;
export const markImageInFlight = () => () => undefined;
export const attachImageToPost = async () => null;
export const dropUnusedPostImage = async () => false;
export const notePostImageFailure = async () => false;
