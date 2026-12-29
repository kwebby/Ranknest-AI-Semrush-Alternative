/**
 * Contract for the shared live graph engine (components/graph/ForceGraph.tsx).
 *
 * Two consumers today, the internal-links map and the Brain. Both are the same engine with
 * different props, so a fix to hit-testing or zoom lands in both: check both after a change.
 *
 * Colours can be theme tokens ("var(--s1)"). The engine reads their values again whenever the
 * theme changes, so props never need to know which theme is on.
 *
 * Pure types — client-safe.
 */

import type { ReactNode } from "react";

export interface GraphNode {
  id: string;
  label: string;
  /** Colour key, looked up in `ForceGraphProps.colors`. */
  group: string;
  /** Relative importance. 1 is ordinary; the engine maps it to a radius on a sqrt scale. */
  size?: number;
  /** Overrides the group colour for this node. */
  color?: string;
  /** Its shape, a second cue beside the colour. Default "dot". */
  shape?: "dot" | "square";
  /**
   * An outline colour — e.g. red for an orphan page. A second cue after the fill colour, so it is
   * drawn on a cloud's puffs too (faintly), not only on condensed discs.
   */
  ring?: string | null;
  /** The ring's line: solid (default), dashed or dotted — so kinds differ by more than colour. */
  ringStyle?: "solid" | "dashed" | "dotted";
  /** Secondary line shown under the label on hover / in the tooltip. */
  subtitle?: string;
  /**
   * Epoch ms when this node came into existence. Nodes born within the last few seconds of
   * being added animate in (scale up from their neighbour's position, with a brief glow)
   * instead of popping into place. Omit for nodes present on first render.
   */
  bornAt?: number;
  /**
   * Epoch ms when it was added to the data. When every node has one, and they cover two days or
   * more, the controls show the growth timeline and Replay.
   */
  at?: number;
}

export interface GraphLink {
  source: string;
  target: string;
  /** 0..1+. Thicker and more opaque as it grows. */
  weight?: number;
  /** Free-form; the engine only uses it to pick a colour from `linkColors`. */
  kind?: string;
  /** Muted, thin — e.g. nav/footer boilerplate links. */
  muted?: boolean;
  /** Draw an arrowhead at the target when the link is highlighted. */
  directed?: boolean;
}

/** One connection of the hovered node, as the tooltip lists it. */
export interface GraphNeighbor {
  node: GraphNode;
  /** The link's kind, if any. */
  kind?: string;
  /** "out": hovered → neighbour; "in": neighbour → hovered; "both": undirected. */
  direction: "in" | "out" | "both";
}

/** What the engine reports about the node under the pointer. */
export interface GraphHover {
  node: GraphNode;
  /** The most important connections, strongest first (capped). */
  neighbors: GraphNeighbor[];
  /** Every distinct connected node, including those not in `neighbors`. */
  total: number;
}

export interface ForceGraphHandle {
  /** Fit every node into view now, animated. Counts as the user taking the camera. */
  zoomToFit(durationMs?: number): void;
  /**
   * Fit once the layout settles, and keep framing it while it grows — unless the user
   * zooms, pans or drags first. Use this after loading or growing data, not zoomToFit.
   */
  fitWhenSettled(): void;
  /** Centre and zoom on one node, animated. */
  focusNode(id: string, zoom?: number): void;
  /** A PNG data URL of the current frame, or null if the canvas is not ready. */
  toPNG(): string | null;
  /** Kick the simulation back to life after a layout-affecting change. */
  reheat(alpha?: number): void;
}

export interface ForceGraphProps {
  nodes: GraphNode[];
  links: GraphLink[];
  /** group → colour (any CSS colour string). Unknown groups fall back to a neutral slate. */
  colors: Record<string, string>;
  /** link kind → colour. Defaults to the source node's colour. */
  linkColors?: Record<string, string>;

  /** group → its name ("Keyword research"), under the name of the hovered and selected nodes. */
  groupLabels?: Record<string, string>;
  /** What to show before a node's name in the hover card, such as its site's icon. */
  nodeIcon?: (node: GraphNode) => ReactNode;

  /**
   * The design's controls. "on": readings, zoom, and the animation bar (play and pause, speed, the
   * growth timeline when the nodes have dates, and the effects). "zoom" (default): the zoom buttons
   * only. "off": none.
   */
  controls?: "on" | "zoom" | "off";
  /**
   * Where the person's animation choices are kept on this computer. A graph without the animation
   * bar follows only the saved play or pause, so pausing one graph also stops its smaller copies.
   */
  motionKey?: string;
  /**
   * Pixels that the page covers with its own legend (left) and panel (right). Framing, jumps, the
   * hover card and the zoom buttons stay clear of them. `corner` is what the animation bar leaves
   * free at the bottom right, for buttons the page floats there. `top` is what the top-left corner
   * still covers when `left` is 0 (a closed legend), which only the readings and zoom have to miss.
   */
  insets?: { left?: number; right?: number; corner?: number; top?: number };
  /** Called with the animation bar's height (0 without one) whenever it changes. */
  onBar?: (height: number) => void;
  /** Draw the coordinate grid. Default true. */
  grid?: boolean;
  /** What the graph shows, for screen readers. Say where the same data is in words. */
  label?: string;

  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  /** Fired as the pointer moves over nodes; null when it leaves them. */
  onHover?: (id: string | null) => void;
  /** Search matches: everything else dims, matches get a halo. null/undefined = no search. */
  highlight?: ReadonlySet<string> | null;

  /** CSS height. Width always fills the container. Default "100%". */
  height?: number | string;
  className?: string;
  /** Background of the canvas: a colour or a theme token. Default transparent, for a holder filled with --bg. */
  background?: string;

  /**
   * Keep the simulation gently alive forever — nodes drift and breathe instead of freezing.
   * false settles, then sleeps until touched. Nothing moves by itself while it's paused, or when
   * the computer asks for reduced motion.
   */
  live?: boolean;
  /** Signals travelling along links, like synapses firing. With the controls on, this is the starting choice. */
  pulses?: boolean;
  /** A soft pointer field: nodes near the cursor lean away and glow. With the controls on, this is the starting choice. */
  sensors?: boolean;
  /**
   * Draw nodes as soft, textured puffs — a nebula — instead of solid shapes, with a slow wave
   * travelling out through the field and each puff breathing on its own clock. Idle links are
   * hairlines, and a small exact mark sits inside each puff. The hovered or selected node,
   * everything connected to it, and search matches turn solid, with their links drawn in full.
   * With the controls on, this is the starting choice.
   */
  cloud?: boolean;
  /** The tooltip lists the hovered node's connections. */
  hoverNeighbors?: boolean;
  /** What that list says for a node with none drawn. Default "No connections yet" (the Brain's words). */
  noNeighborsText?: string;
  /**
   * link kind → how the tooltip names it ("About", "Came from"). A directed kind can be
   * worded per end with "kind:in" / "kind:out" keys; without one, an arrow shows direction.
   */
  linkLabels?: Record<string, string>;
  /** "auto" shows labels by zoom level and importance; "always" / "hover" are what they say. */
  labels?: "auto" | "always" | "hover";
  /** Show arrowheads on highlighted directed links. */
  arrows?: boolean;
  /**
   * "always" (default): the scroll wheel zooms — right for a full-screen graph.
   * "modifier": plain scrolling passes through to the page and only pinch or ⌘/Ctrl+scroll
   * zooms, the way embedded maps behave — right for a graph sitting inside a long report,
   * where capturing the wheel traps the reader half-way down the page.
   */
  scrollZoom?: "always" | "modifier";
  /** Link rest length in px at zoom 1. Default 70. */
  linkDistance?: number;
  /** Many-body strength (negative repels). Default -140. */
  charge?: number;

  /** DOM id on the <canvas>, so callers can export it. */
  canvasId?: string;
  /** Rendered centred over the canvas when there are no nodes. */
  empty?: ReactNode;
  /** Called once the engine has laid out its first frame. */
  onReady?: () => void;
}
