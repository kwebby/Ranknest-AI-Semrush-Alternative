"use client";

import type { KeyboardEvent } from "react";
import { Handle, Position } from "@xyflow/react";
import { useFlow } from "./context";

/**
 * A card's connection point: links arrive on the left and leave on the right.
 *
 * On the AI Flow canvas (`connectByKey`) it can also be used with the keyboard. Enter or Space does what a
 * click does: React Flow joins the first point picked to the second. Planner shows the same cards and
 * connects them its own way, so its points stay out of the Tab order.
 */
export function CardHandle({ side, name, small = false }: { side: "in" | "out"; name: string; small?: boolean }) {
  const { connectByKey } = useFlow();
  const out = side === "out";
  const keys = connectByKey
    ? {
        tabIndex: 0,
        role: "button",
        title: out ? "Drag to connect, or drop on empty space for a new document" : "Connection point: links arrive here",
        "aria-label": out ? `Connect from ${name}` : `Connect to ${name}`,
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.click();
        },
      }
    : {};
  return (
    <Handle
      type={out ? "source" : "target"}
      position={out ? Position.Right : Position.Left}
      className={`${small ? "!h-2 !w-2" : "!h-2.5 !w-2.5"} !border-2 !border-bg ${out ? "!bg-acc" : "!bg-ink3"}`}
      {...keys}
    />
  );
}
