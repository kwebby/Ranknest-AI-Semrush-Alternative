"use client";

import { useCallback, useState } from "react";

/**
 * How tall a menu that opens upwards may be, so its top stays inside the chat: in a new chat the
 * message box sits in the middle of the page. Put `ref` on the menu. `taken` is what's around its
 * list (a heading, the gap to the box), and `max` is the list's height when there's plenty of room.
 */
export function useRoomAbove(max: number, taken: number): [(el: HTMLElement | null) => void, number] {
  const [room, setRoom] = useState(max);
  const ref = useCallback(
    (el: HTMLElement | null) => {
      const area = el?.closest("section");
      if (!el || !area) return;
      // Its bottom edge doesn't move, however tall it is.
      setRoom(Math.max(96, Math.min(max, Math.floor(el.getBoundingClientRect().bottom - area.getBoundingClientRect().top - taken))));
    },
    [max, taken],
  );
  return [ref, room];
}
