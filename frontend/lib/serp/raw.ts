/**
 * Raw DataForSEO SERP payload shapes — only the fields the mappers read.
 *
 * Kept out of lib/serp/types.ts because that file is imported by client
 * components; nothing here should ever cross into the browser bundle.
 */

export type RawSerpRating = { value?: number; votes_count?: number };

export type RawAiReference = {
  title?: string;
  url?: string;
  domain?: string;
  text?: string;
  source?: string;
};

export type RawSerpItem = {
  type?: string;
  rank_group?: number;
  rank_absolute?: number;
  title?: string;
  url?: string;
  domain?: string;
  /* organic — DFS uses a different snippet field per result flavour */
  description?: string;
  extended_snippet?: string;
  pre_snippet?: string;
  snippet?: string;
  text?: string;
  breadcrumb?: string;
  website_name?: string;
  is_featured_snippet?: boolean;
  is_video?: boolean;
  rating?: RawSerpRating;
  /* ai_mode / ai_overview */
  markdown?: string;
  references?: RawAiReference[];
  /* youtube */
  channel_name?: string;
  channel_url?: string;
  views_count?: number;
  publication_date?: string;
  duration_time?: string;
  is_shorts?: boolean;
  thumbnail_url?: string;
  /* amazon */
  price_from?: number;
  currency?: string;
  data_asin?: string;
  is_amazon_choice?: boolean;
  bought_past_month?: number;
  image_url?: string;
};

export type RawSerpResult = {
  se_results_count?: number;
  items?: RawSerpItem[];
  /** Not DataForSEO's: the `cost` its task envelope reported, attached by lib/serp/api so the report can show it. */
  taskCost?: number | null;
};
