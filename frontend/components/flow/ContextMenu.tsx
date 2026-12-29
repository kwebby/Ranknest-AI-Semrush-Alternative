"use client";

import type { ReactNode } from "react";
import { BringToFront, Copy, Eye, FileText, Pencil, Search, SendToBack, Sparkles, StickyNote, Trash2 } from "lucide-react";
import { Menu } from "./Menu";
import { opensAs } from "./opening";
import type { NodeKind } from "./types";

/**
 * Right-click menu — node actions when opened on a node, "Add here" when opened
 * on empty canvas (the click position becomes the new node's position).
 *
 * Research, outlines and images get "View" instead of "Edit": there is nothing to edit on them.
 */

export interface CanvasMenu {
  x: number;
  y: number;
  nodeId?: string;
  /** Flow-space coordinates of the click, for "Add here". */
  flow?: { x: number; y: number };
}

function MenuItem({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button type="button" role="menuitem" onClick={onClick} className={`rn-pop-item ${danger ? "text-bad" : ""}`}>
      {icon}
      <span>{label}</span>
    </button>
  );
}

const Line = () => <div role="separator" className="my-1 h-px shrink-0 bg-line" />;

export function ContextMenu({
  menu,
  kind,
  onClose,
  onEdit,
  onAskAI,
  onDuplicate,
  onFront,
  onBack,
  onDelete,
  onAddDoc,
  onAddSticky,
  onAddResearch,
}: {
  menu: CanvasMenu;
  kind?: NodeKind;
  onClose: () => void;
  onEdit: () => void;
  onAskAI: () => void;
  onDuplicate: () => void;
  onFront: () => void;
  onBack: () => void;
  onDelete: () => void;
  onAddDoc: () => void;
  onAddSticky: () => void;
  onAddResearch: () => void;
}) {
  // Closed first, so an item that moves the focus (Edit, Ask AI) keeps it.
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const opens = opensAs(kind);

  return (
    <>
      {/* A right-click elsewhere only closes this menu. */}
      <div
        aria-hidden
        data-menu-scrim
        className="fixed inset-0 z-[55]"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <Menu
        label={menu.nodeId ? "Card actions" : "Add here"}
        onClose={onClose}
        className="fixed z-[56] w-[200px]"
        style={{
          left: Math.max(8, Math.min(menu.x, window.innerWidth - 208)),
          top: Math.max(8, Math.min(menu.y, window.innerHeight - (menu.nodeId ? 236 : 148))),
        }}
      >
        {menu.nodeId ? (
          <>
            {opens === "view" ? (
              <MenuItem icon={<Eye aria-hidden />} label="View" onClick={run(onEdit)} />
            ) : (
              <MenuItem icon={<Pencil aria-hidden />} label={opens === "editor" ? "Edit (full screen)" : "Edit"} onClick={run(onEdit)} />
            )}
            <MenuItem icon={<Sparkles aria-hidden className="text-acc-ink" />} label="Ask AI about this" onClick={run(onAskAI)} />
            <MenuItem icon={<Copy aria-hidden />} label="Duplicate" onClick={run(onDuplicate)} />
            <Line />
            <MenuItem icon={<BringToFront aria-hidden />} label="Bring to front" onClick={run(onFront)} />
            <MenuItem icon={<SendToBack aria-hidden />} label="Send to back" onClick={run(onBack)} />
            <Line />
            <MenuItem icon={<Trash2 aria-hidden />} label="Delete" danger onClick={run(onDelete)} />
          </>
        ) : (
          <>
            <div className="px-2.5 pt-1.5 pb-1 text-[11px] text-ink2">Add here</div>
            <MenuItem icon={<FileText aria-hidden />} label="Document" onClick={run(onAddDoc)} />
            <MenuItem icon={<StickyNote aria-hidden />} label="Sticky note" onClick={run(onAddSticky)} />
            <MenuItem icon={<Search aria-hidden />} label="Research" onClick={run(onAddResearch)} />
          </>
        )}
      </Menu>
    </>
  );
}
