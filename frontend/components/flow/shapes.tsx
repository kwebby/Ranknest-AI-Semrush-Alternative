import {
  AlertTriangle,
  ArrowRight,
  Award,
  Bell,
  Camera,
  Check,
  CheckCircle2,
  Cloud,
  Crown,
  Flag,
  Flame,
  Gift,
  Heart,
  Lightbulb,
  MapPin,
  Moon,
  Music,
  Quote,
  Rocket,
  Smile,
  Sparkles,
  Star,
  Sun,
  Tag,
  Target,
  ThumbsUp,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { ShapeType } from "./types";

/**
 * Whiteboard primitives: sticker icons, emoji, shapes and the swatch palette.
 *
 * Shapes are drawn in a fixed 0–100 viewBox and stretched by the node, with
 * `vectorEffect: non-scaling-stroke` so the outline keeps its weight however far
 * the shape is dragged.
 */

export const STICKER_ICONS: Record<string, LucideIcon> = {
  Star,
  Heart,
  Check,
  CheckCircle2,
  ArrowRight,
  Zap,
  Sparkles,
  Flame,
  ThumbsUp,
  Smile,
  Bell,
  Flag,
  MapPin,
  Tag,
  Award,
  Target,
  Lightbulb,
  Rocket,
  Crown,
  Gift,
  Music,
  Camera,
  Sun,
  Moon,
  Cloud,
  AlertTriangle,
  Quote,
};

export const EMOJI = [
  "😀",
  "😍",
  "🤩",
  "😎",
  "🥳",
  "🤔",
  "👍",
  "👏",
  "🙌",
  "🔥",
  "✨",
  "⭐",
  "💡",
  "🚀",
  "🎯",
  "✅",
  "❌",
  "⚠️",
  "❤️",
  "💯",
  "📈",
  "📌",
  "🏆",
  "🎉",
];

export const SHAPE_LABELS: Record<ShapeType, string> = {
  rect: "Rectangle",
  rounded: "Rounded",
  ellipse: "Ellipse",
  triangle: "Triangle",
  diamond: "Diamond",
  star: "Star",
  hexagon: "Hexagon",
  arrow: "Arrow",
  line: "Line",
  heart: "Heart",
};

export const SHAPE_KEYS = Object.keys(SHAPE_LABELS) as ShapeType[];

export const PALETTE = [
  "#111827",
  "#ffffff",
  "#ef4444",
  "#f97316",
  "#f59e0b",
  "#eab308",
  "#22c55e",
  "#10b981",
  "#06b6d4",
  "#3b82f6",
  "#6366f1",
  "#8b5cf6",
  "#a855f7",
  "#ec4899",
  "#f43f5e",
  "#fde68a",
  "#bfdbfe",
  "#c7d2fe",
  "#fbcfe8",
  "#94a3b8",
];

export function renderShape(type: ShapeType, fill: string, stroke: string, strokeWidth: number) {
  const props = {
    fill: type === "line" ? "none" : fill,
    stroke,
    strokeWidth,
    vectorEffect: "non-scaling-stroke" as const,
    strokeLinejoin: "round" as const,
    strokeLinecap: "round" as const,
  };

  switch (type) {
    case "rect":
      return <rect x="2" y="2" width="96" height="96" {...props} />;
    case "rounded":
      return <rect x="2" y="2" width="96" height="96" rx="14" {...props} />;
    case "ellipse":
      return <ellipse cx="50" cy="50" rx="48" ry="48" {...props} />;
    case "triangle":
      return <polygon points="50,3 97,97 3,97" {...props} />;
    case "diamond":
      return <polygon points="50,3 97,50 50,97 3,50" {...props} />;
    case "hexagon":
      return <polygon points="28,4 72,4 98,50 72,96 28,96 2,50" {...props} />;
    case "star":
      return <polygon points="50,2 61,38 98,38 68,60 79,97 50,74 21,97 32,60 2,38 39,38" {...props} />;
    case "arrow":
      return <polygon points="2,36 60,36 60,14 98,50 60,86 60,64 2,64" {...props} />;
    case "heart":
      return (
        <path d="M50 88 C18 64 4 44 16 26 C26 12 44 14 50 32 C56 14 74 12 84 26 C96 44 82 64 50 88 Z" {...props} />
      );
    case "line":
      return (
        <line
          x1="3"
          y1="50"
          x2="97"
          y2="50"
          fill="none"
          stroke={stroke === "transparent" ? fill : stroke}
          strokeWidth={strokeWidth}
          vectorEffect="non-scaling-stroke"
          strokeLinecap="round"
        />
      );
  }
}
