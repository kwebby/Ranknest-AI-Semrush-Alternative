/**
 * The composer's attachments: picking, dropping or pasting files, uploading each to the chat
 * it is for (POST /api/ai/uploads, with progress), and handing the uploaded ones to the message.
 *
 * Files go to the conversation the composer is writing to. A new chat has no id until its first
 * message, so the composer mints one (a "draft" id) and uploads there; the first message then starts
 * the conversation under that id (StartRunBody.conversationId), and the next new chat mints another.
 * Switching to another chat with files waiting drops them (they belong to the chat they were
 * uploaded to) and says so.
 *
 * The checks here are a courtesy that saves an upload; the route checks again. The send waits
 * until every file has arrived, and a file that failed must be removed (or tried again) first, so
 * a message never goes out with fewer files than the user sees.
 *
 * No JSX: the tray is ./AttachmentTray.tsx. The pure parts are exported for the tests.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_ATTACHMENTS,
  attachmentProblem,
  attachmentTypeOf,
  type ChatAttachment,
} from "@/lib/ai/attachments/types";
import type { Reference } from "./types";

export type UploadState = "uploading" | "done" | "error";

export interface PendingAttachment {
  /** The chat it was uploaded to: the only one it can be sent in. */
  target?: string;
  /** Local key (React key, remove/retry). */
  key: string;
  name: string;
  size: number;
  mime: string;
  state: UploadState;
  /** 0..1 while uploading. */
  progress: number;
  /** What went wrong, in the user's words. */
  error?: string;
  /** False when trying the same file again cannot help (the server refused it: type, size, contents). */
  retryable?: boolean;
  /** The server's record once it arrived. */
  attachment?: ChatAttachment;
  /** A picture's local preview (object URL), revoked when the chip goes. */
  previewUrl?: string;
  /** The file itself, kept for Try again. */
  file?: File;
}

const newId = (): string =>
  typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Which of `files` can join `current`: the count cap first (in order), then each file's own check.
 * Refusals are one line each, in the user's words.
 */
export function admitFiles(current: number, files: readonly Pick<File, "name" | "size" | "type">[]): { accepted: number[]; refusals: string[] } {
  const accepted: number[] = [];
  const refusals: string[] = [];
  let room = Math.max(0, MAX_ATTACHMENTS - current);
  let overCap = 0;
  files.forEach((f, i) => {
    const problem = attachmentProblem({ name: f.name, size: f.size, type: f.type });
    if (problem) {
      refusals.push(problem);
      return;
    }
    if (room <= 0) {
      overCap++;
      return;
    }
    room--;
    accepted.push(i);
  });
  if (overCap) refusals.push(`A message can carry up to ${MAX_ATTACHMENTS} files, so ${overCap === 1 ? "one was" : `${overCap} were`} left out.`);
  return { accepted, refusals };
}

/** The tray's one line of status, or null when it is all ready. */
export function trayStatus(items: readonly Pick<PendingAttachment, "state" | "retryable">[]): { busy: boolean; failed: number; text: string | null } {
  const uploading = items.filter((i) => i.state === "uploading").length;
  const failed = items.filter((i) => i.state === "error");
  if (uploading) return { busy: true, failed: failed.length, text: `Uploading ${uploading} file${uploading === 1 ? "" : "s"}…` };
  if (failed.length) {
    const one = failed.length === 1;
    const again = failed.some((i) => i.retryable !== false) ? "Try again, or remove" : "Remove";
    return { busy: false, failed: failed.length, text: `${one ? "A file" : `${failed.length} files`} couldn't be attached. ${again} ${one ? "it" : "them"} to send.` };
  }
  return { busy: false, failed: 0, text: null };
}

/** What a failed upload says: the server's words when it sent some. */
async function uploadError(status: number, body: string): Promise<string> {
  try {
    const json = JSON.parse(body) as { message?: string; error?: string };
    if (json.error === "cross_site") return "The upload was refused because it didn't come from the app.";
    if (json.message) return json.message;
  } catch {
    /* not JSON */
  }
  return status === 413 ? "That file is too large to attach." : "The file couldn't be uploaded. Try again.";
}

/**
 * Upload one file with progress (XMLHttpRequest: fetch reports no upload progress). Rejects with
 * an Error whose message the chip shows; an abort rejects with name "AbortError".
 */
export function uploadAttachment(
  conversationId: string,
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<ChatAttachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/ai/uploads");
    xhr.responseType = "text";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const json = JSON.parse(xhr.responseText) as { attachment?: ChatAttachment };
          if (json.attachment?.id) return resolve(json.attachment);
        } catch {
          /* fall through */
        }
        return reject(new Error("The file couldn't be uploaded. Try again."));
      }
      // A 4xx is the server refusing this file (its type, size or contents): the same bytes would be refused again.
      void uploadError(xhr.status, xhr.responseText).then((m) => reject(Object.assign(new Error(m), { permanent: xhr.status >= 400 && xhr.status < 500 })));
    };
    xhr.onerror = () => reject(new Error("RanknestAI's local server didn't answer. Check that the app is still running, then try again."));
    xhr.onabort = () => reject(Object.assign(new Error("Upload cancelled."), { name: "AbortError" }));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    const form = new FormData();
    form.append("conversationId", conversationId);
    form.append("file", file, file.name || "pasted-image.png");
    xhr.send(form);
  });
}

export interface AttachmentsApi {
  items: PendingAttachment[];
  /** Add picked, dropped or pasted files (checked, then uploaded). */
  add: (files: readonly File[]) => void;
  remove: (key: string) => void;
  retry: (key: string) => void;
  /** After a send: the chips go (their files went with the message). */
  clear: () => void;
  /**
   * Call it as a message takes the files, then call what it returns with whether the message was sent.
   * Sent files leave the tray. Refused ones stay, with the id they were uploaded to. If another chat
   * was opened meanwhile, its own files are left alone. Returns whether this is still the same chat.
   */
  handOver: () => (sent: boolean) => boolean;
  /** Uploaded files, ready to send. */
  ready: ChatAttachment[];
  /** An upload is still going: Send waits. */
  busy: boolean;
  /** Files that failed and still sit in the tray: Send waits for them to be removed or retried. */
  failed: number;
  /** One line about files that were refused or dropped (dismissable). */
  notice: string | null;
  dismissNotice: () => void;
  /** The conversation id the files went to: the open chat's, or the draft id for a new one. */
  targetId: string;
  /** The draft id, when the files went to a chat that does not exist yet (send it as the conversation id). */
  draftId: string | null;
}

/**
 * The composer's attachments for the chat with this id (null: a new chat). `chatKey` is the provider's:
 * when it changes, the last new chat may have started, so the next one gets an id of its own.
 *
 * Change `carry` together with the chat to take the files along. A file belongs to the chat it was
 * uploaded to, so each one is uploaded again, to the new chat.
 */
export function useAttachments(conversationId: string | null, opts: { chatKey?: number; carry?: number; upload?: typeof uploadAttachment } = {}): AttachmentsApi {
  const upload = opts.upload ?? uploadAttachment;
  const [items, setItems] = useState<PendingAttachment[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const controllers = useRef(new Map<string, AbortController>());
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // A new chat's files go to a minted id; once a message has started the chat under it, the next
  // new chat needs a fresh one (or its files would join the chat just sent).
  const draft = useRef<string>("");
  if (!draft.current) draft.current = newId();
  const draftUsed = useRef(false);
  if (conversationId && conversationId === draft.current) draftUsed.current = true;
  // Seeing the chat open under its id isn't enough: the user can leave before it has started, and
  // the next message would then join the chat they left.
  const draftKey = useRef(opts.chatKey);
  if (draftKey.current !== opts.chatKey) {
    draftKey.current = opts.chatKey;
    draftUsed.current = true;
  }
  if (!conversationId && draftUsed.current) {
    draft.current = newId();
    draftUsed.current = false;
  }
  const targetId = conversationId ?? draft.current;
  const target = useRef(targetId);
  target.current = targetId;
  /** The chat whose files went with a message that's still being sent. */
  const handedOver = useRef<string | null>(null);

  const dropAll = useCallback(() => {
    for (const c of controllers.current.values()) c.abort();
    controllers.current.clear();
    for (const i of itemsRef.current) if (i.previewUrl) URL.revokeObjectURL(i.previewUrl);
    setItems([]);
  }, []);

  const start = useCallback(
    (key: string, file: File, target: string) => {
      const controller = new AbortController();
      controllers.current.set(key, controller);
      const patch = (p: Partial<PendingAttachment>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...p } : i)));
      upload(target, file, (progress) => patch({ progress }), controller.signal).then(
        (attachment) => {
          controllers.current.delete(key);
          patch({ state: "done", progress: 1, attachment, name: attachment.name });
        },
        (err: Error & { permanent?: boolean }) => {
          controllers.current.delete(key);
          if (err?.name === "AbortError") return;
          patch({ state: "error", error: err?.message || "The file couldn't be uploaded. Try again.", retryable: !err?.permanent });
        },
      );
    },
    [upload],
  );

  // Files belong to the chat they were uploaded to: another chat opened means they are dropped.
  const lastTarget = useRef(targetId);
  const lastCarry = useRef(opts.carry);
  useEffect(() => {
    if (lastTarget.current === targetId) return;
    const left = lastTarget.current;
    lastTarget.current = targetId;
    const carried = lastCarry.current !== opts.carry;
    lastCarry.current = opts.carry;
    const again = carried ? itemsRef.current.filter((i) => i.file) : [];
    if (again.length) {
      for (const c of controllers.current.values()) c.abort();
      controllers.current.clear();
      setItems(again.map((i) => ({ ...i, target: targetId, state: "uploading", progress: 0, attachment: undefined, error: undefined })));
      for (const i of again) start(i.key, i.file!, targetId);
    } else if (itemsRef.current.length) {
      dropAll();
      // Files on their way with a message weren't removed.
      if (handedOver.current !== left) setNotice("The attached files were removed because another chat was opened. Attach them again here.");
    }
  }, [targetId, opts.carry, dropAll, start]);

  // Leaving the composer: stop uploads and free the previews.
  useEffect(() => () => dropAll(), [dropAll]);

  const add = useCallback(
    (files: readonly File[]) => {
      if (!files.length) return;
      const { accepted, refusals } = admitFiles(itemsRef.current.length, files);
      setNotice(refusals.length ? refusals.join(" ") : null);
      const added: PendingAttachment[] = accepted.map((index) => {
        const file = files[index];
        const image = attachmentTypeOf(file.name, file.type)?.kind === "image";
        return {
          key: newId(),
          target: targetId,
          name: file.name || "pasted-image.png",
          size: file.size,
          mime: file.type,
          state: "uploading",
          progress: 0,
          file,
          ...(image && typeof URL !== "undefined" && URL.createObjectURL ? { previewUrl: URL.createObjectURL(file) } : {}),
        };
      });
      if (!added.length) return;
      setItems((list) => [...list, ...added]);
      for (const item of added) start(item.key, item.file!, targetId);
    },
    [start, targetId],
  );

  const remove = useCallback((key: string) => {
    controllers.current.get(key)?.abort();
    controllers.current.delete(key);
    setItems((list) => {
      const gone = list.find((i) => i.key === key);
      if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
      return list.filter((i) => i.key !== key);
    });
  }, []);

  const retry = useCallback(
    (key: string) => {
      const item = itemsRef.current.find((i) => i.key === key);
      if (!item?.file || item.state !== "error" || item.retryable === false) return;
      setItems((list) => list.map((i) => (i.key === key ? { ...i, state: "uploading", progress: 0, error: undefined } : i)));
      start(key, item.file, targetId);
    },
    [start, targetId],
  );

  const clear = useCallback(() => {
    for (const i of itemsRef.current) if (i.previewUrl) URL.revokeObjectURL(i.previewUrl);
    setItems([]);
    setNotice(null);
  }, []);

  const handOver = useCallback(() => {
    const from = target.current;
    handedOver.current = from;
    return (sent: boolean): boolean => {
      if (handedOver.current === from) handedOver.current = null;
      const same = target.current === from;
      if (same && sent) clear();
      return same;
    };
  }, [clear]);

  // Just after another chat opens, these are still the last one's, until the effect above has run. None
  // of them is ready here, and Send waits.
  const mine = items.every((i) => i.target === targetId);
  const status = trayStatus(items);
  return {
    items,
    add,
    remove,
    retry,
    clear,
    handOver,
    ready: mine ? items.filter((i) => i.state === "done" && i.attachment).map((i) => i.attachment!) : [],
    busy: status.busy || !mine,
    failed: status.failed,
    notice,
    dismissNotice: () => setNotice(null),
    targetId,
    draftId: conversationId ? null : draft.current,
  };
}

/** The files in a paste (a screenshot, files copied in Finder/Explorer), or [] for text. */
export function filesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files ?? []);
  if (files.length) return files;
  return Array.from(data.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((f): f is File => !!f);
}

/** A drag that carries files (not text dragged out of the page). */
export const dragHasFiles = (data: DataTransfer | null): boolean => !!data && Array.from(data.types ?? []).includes("Files");

/**
 * Try again / Run again: what the question carried (its files and "@" references), and (after a start
 * that never reached the server) the id its files were uploaded to, so the second try sends them too.
 * The page a question included is not kept in full, so it is not sent again.
 */
export function retryExtras(
  messages: readonly { id: string; role: string; attachments?: ChatAttachment[]; references?: Reference[]; draftConversationId?: string }[],
  assistantId: string,
): { attachments?: ChatAttachment[]; references?: Reference[]; draftConversationId?: string } {
  const i = messages.findIndex((m) => m.id === assistantId);
  for (let j = (i < 0 ? messages.length : i) - 1; j >= 0; j--) {
    const m = messages[j];
    if (m.role !== "user") continue;
    return {
      ...(m.attachments?.length ? { attachments: m.attachments } : {}),
      ...(m.references?.length ? { references: m.references } : {}),
      ...(m.draftConversationId ? { draftConversationId: m.draftConversationId } : {}),
    };
  }
  return {};
}
