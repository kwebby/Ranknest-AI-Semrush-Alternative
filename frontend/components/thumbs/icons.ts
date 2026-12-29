import {
  Activity,
  AlignJustify,
  Angry,
  Aperture,
  ArrowRight,
  Banknote,
  Bold,
  Box,
  Brain,
  Brush,
  Camera,
  CaseUpper,
  ChefHat,
  Circle,
  CircleDot,
  Columns2,
  Drama,
  Flame,
  FlaskConical,
  Frown,
  Gamepad2,
  Glasses,
  HardHat,
  Hash,
  HelpCircle,
  Italic,
  Laugh,
  Layers,
  Meh,
  Newspaper,
  Palette,
  PartyPopper,
  PenLine,
  Search,
  Shirt,
  Smile,
  Sparkles,
  Square,
  Timer,
  Trophy,
  Type,
  Zap,
  type LucideIcon,
} from "lucide-react";

/**
 * Lucide icon for each offered choice, keyed by the stored VALUE.
 *
 * Kept out of lib/thumbs/types.ts on purpose: that module is imported by server code
 * (projects-store, generate), and hanging the icon library off it would pull all of
 * lucide-react into server bundles to render nothing.
 *
 * Keyed by value rather than carried on the Choice object so a user's own typed value
 * simply misses the map and falls back — no lookup ever throws, and adding a preset later
 * only means adding a row here.
 */
export const CHOICE_ICONS: Record<string, LucideIcon> = {
  // expressions
  "keep as in the photo": Camera,
  shocked: Zap,
  excited: PartyPopper,
  laughing: Laugh,
  serious: Meh,
  confused: HelpCircle,
  thinking: Brain,
  confident: Glasses,
  angry: Angry,
  curious: Search,
  smug: Smile,
  exhausted: Frown,

  // clothing
  "casual t-shirt": Shirt,
  hoodie: Layers,
  "smart shirt": Shirt,
  "suit and tie": Drama,
  "lab coat": FlaskConical,
  sportswear: Activity,
  "high-vis workwear": HardHat,
  "chef whites": ChefHat,
  "denim jacket": Layers,

  // fonts
  bold: Bold,
  italic: Italic,
  comic: Zap,
  editorial: Newspaper,
  condensed: CaseUpper,
  handwritten: PenLine,

  // styles
  photoreal: Camera,
  "3d": Box,
  hypersaturated: Aperture,
  minimal: Square,
  gaming: Gamepad2,
  documentary: AlignJustify,
  cartoon: Brush,

  // accessories
  "arrow pointing at the subject": ArrowRight,
  "red circle highlight": Circle,
  "glowing outline around the subject": Sparkles,
  "money / cash": Banknote,
  trophy: Trophy,
  flames: Flame,
  "explosion burst": Zap,
  "question marks": HelpCircle,
  "before / after split": Columns2,
  "countdown numbers": Timer,
};

/** Anything the user typed themselves gets the "written by hand" mark. */
export const CUSTOM_ICON: LucideIcon = PenLine;

/** Never throws: an unmapped value is a custom one. */
export function iconFor(value: string, fallback: LucideIcon = CircleDot): LucideIcon {
  return CHOICE_ICONS[value] ?? fallback;
}

/** Icons for the Details page section headers. */
export const SECTION_ICONS = {
  headline: Type,
  people: Drama,
  background: Palette,
  screenshots: Aperture,
  look: Brush,
  model: Box,
  ratio: Square,
  colours: Palette,
  accessories: Sparkles,
  variations: Hash,
} satisfies Record<string, LucideIcon>;
