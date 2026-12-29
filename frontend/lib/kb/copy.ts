/**
 * What the app says about search without an embeddings key, in one place for the surfaces added
 * after the Knowledge Base page (the Brain, X Master): the same sentence everywhere, so a user
 * reads one rule rather than a different warning per screen. Client-safe (no imports).
 */

/** The page's wording (components/kb/KnowledgeBaseView, components/internal-links/autolinkCopy). */
export const KEYWORD_ONLY = "Keyword search only — add an OpenAI or OpenRouter key for meaning-based search.";

/** The key is set but the embeddings API refused it: the text was still stored, for keyword search. */
export const KEY_REFUSED = "Your embeddings key was refused, so this was indexed for keyword search only. Check the key in Settings.";

/** The note an indexer returns for what it stored: null when it got vectors. */
export const searchNote = (vectors: unknown, error?: string): string | null =>
  vectors ? null : error ? KEY_REFUSED : KEYWORD_ONLY;
