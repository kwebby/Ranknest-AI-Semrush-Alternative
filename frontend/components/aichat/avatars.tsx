import * as LucideIcons from "lucide-react";
import { Wrench, type LucideIcon, type LucideProps } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Mascot, type MascotState } from "@/components/ui/Mascot";

/**
 * The assistant's avatar, and the by-name lucide lookup that lets the server
 * pick a tool's icon (tool defs travel as JSON, so the icon is a string).
 *
 * "Match model" mirrors whichever provider the active model belongs to, which
 * is why the brand is derived from the model id rather than stored.
 *
 * The RanknestAI assistant (the brand mark, see Mascot) is the default, so the chat, the dashboard hero and the thinking
 * state all match. It is held still here (one on every reply would be a crowd of
 * animations); the reply being worked on shows it thinking instead (Messages.tsx).
 */

const LUCIDE = LucideIcons as unknown as Record<string, LucideIcon>;

/** Renders any lucide icon by its PascalCase name; falls back to a wrench. */
export function ToolIcon({ name, ...props }: { name: string } & LucideProps) {
  const Icon = LUCIDE[name] ?? Wrench;
  return <Icon {...props} />;
}

export interface AvatarDef {
  id: string;
  label: string;
  kind: "solid" | "brand" | "mascot";
  icon?: string;
  bg?: string;
  brand?: string;
}

export const AVATARS: AvatarDef[] = [
  { id: "mascot", label: "RanknestAI", kind: "mascot" },
  {
    id: "spark",
    label: "Spark",
    kind: "solid",
    icon: "Sparkles",
    bg: "#8f6100",
  },
  { id: "bot", label: "Bot", kind: "solid", icon: "Bot", bg: "#0f7a43" },
  { id: "hex", label: "Hex", kind: "solid", icon: "Hexagon", bg: "#7c3aed" },
  { id: "orbit", label: "Orbit", kind: "solid", icon: "Orbit", bg: "#0ea5e9" },
  { id: "leaf", label: "Leaf", kind: "solid", icon: "Leaf", bg: "#0c3a21" },
  { id: "auto", label: "Match model", kind: "brand", brand: "auto" },
  { id: "claude", label: "Claude", kind: "brand", brand: "claude" },
  { id: "chatgpt", label: "ChatGPT", kind: "brand", brand: "chatgpt" },
  { id: "gemini", label: "Gemini", kind: "brand", brand: "gemini" },
  { id: "perplexity", label: "Perplexity", kind: "brand", brand: "perplexity" },
];

const AVATARS_BY_ID: Record<string, AvatarDef> = Object.fromEntries(AVATARS.map((a) => [a.id, a]));

export const DEFAULT_AVATAR = "mascot";

/** Which provider a model id belongs to — used by the "Match model" avatar. */
function brandForModel(model: string): string {
  const id = (model || "").toLowerCase();
  if (id.includes("claude") || id.includes("anthropic")) return "claude";
  if (id.includes("gpt") || id.includes("openai") || /(^|\/)o\d/.test(id)) return "chatgpt";
  if (id.includes("gemini") || id.includes("google")) return "gemini";
  if (id.includes("perplexity") || id.includes("sonar")) return "perplexity";
  if (id.includes("grok")) return "grok";
  if (id.includes("mistral")) return "mistral";
  if (id.includes("llama") || id.includes("meta")) return "meta";
  if (id.includes("deepseek")) return "deepseek";
  return "spark";
}

export function AssistantAvatar({
  avatar,
  model,
  size = 30,
  state = "idle",
}: {
  avatar: string;
  model?: string;
  size?: number;
  /** The assistant's pose (still); other avatars have none. */
  state?: MascotState;
}) {
  const def = AVATARS_BY_ID[avatar] ?? AVATARS_BY_ID[DEFAULT_AVATAR];
  const radius = Math.max(7, Math.round(0.28 * size));

  if (def.kind === "mascot") return <Mascot size={size} state={state} animated={false} decorative />;

  if (def.kind === "brand") {
    const brand = def.brand === "auto" ? brandForModel(model ?? "") : (def.brand ?? "spark");
    if (brand !== "spark") {
      return (
        <span
          className="flex shrink-0 items-center justify-center border border-line2 bg-white"
          style={{ width: size, height: size, borderRadius: radius }}
        >
          <BrandIcon name={brand} size={Math.round(0.66 * size)} showTitle={false} />
        </span>
      );
    }
  }

  // "Match model" with a model whose maker has no logo here shows the Spark, too.
  const background = def.bg ?? AVATARS_BY_ID.spark.bg;

  return (
    <span
      className="flex shrink-0 items-center justify-center text-white"
      style={{ width: size, height: size, borderRadius: radius, background }}
    >
      <ToolIcon name={def.icon ?? "Sparkles"} size={Math.round(0.5 * size)} />
    </span>
  );
}
