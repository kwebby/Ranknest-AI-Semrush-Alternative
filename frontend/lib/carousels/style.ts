/**
 * The fallback gpt-image-2 style directive.
 *
 * Every slide prompt opens with a style directive. It normally comes from the chosen
 * template (`imagePrompt` / `bodyPrompt`) or from the user's own override;
 * this constant is what's used when neither exists, so generation never produces an
 * unstyled image.
 *
 * Pure data — safe to import on client or server.
 */

export const DEFAULT_STYLE_PROMPT =
  "Clean, modern, high-impact Instagram carousel slide design. Bold high-contrast typography, balanced composition, generous safe margins, premium social-media aesthetic. Flat and uncluttered, perfectly spelled and legible text.";
