"use client";

/**
 * Where someone gives their own X posts: a box to paste into, and a file. Both are read here in the
 * browser (lib/x/own-posts), so choosing a file sends nothing and costs nothing. Whoever shows this
 * has the button that adds them.
 */

import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { describeOwnPosts, joinOwnPosts, readOwnPosts, type OwnPosts } from "@/lib/x/own-posts";
import { Field, fileClass, inputClass, Notice, RemovableTag, Spinner } from "./ui";

export interface OwnDraft {
  text: string;
  file: { name: string; read: OwnPosts } | null;
}
export const NO_OWN_POSTS: OwnDraft = { text: "", file: null };

/** Everything that would be added. */
export const ownPostsIn = ({ text, file }: OwnDraft): OwnPosts => (file ? joinOwnPosts(file.read, readOwnPosts(text)) : readOwnPosts(text));

export function OwnPostsField({ value, onChange, rows = 8 }: { value: OwnDraft; onChange: Dispatch<SetStateAction<OwnDraft>>; rows?: number }) {
  const [reading, setReading] = useState(false);
  const newest = useRef(0);
  const got = ownPostsIn(value);
  const given = !!value.text.trim() || !!value.file;

  async function choose(input: HTMLInputElement) {
    const file = input.files?.[0];
    // Emptied, so the same file can be chosen again after it's changed.
    input.value = "";
    if (!file) return;
    const id = ++newest.current;
    setReading(true);
    const read = await file.text().then(
      (text) => readOwnPosts(text, file.name),
      (): OwnPosts => ({ posts: [], reposts: 0, over: 0, problem: "This file couldn’t be read. It may be too big." }),
    );
    if (id !== newest.current) return;
    setReading(false);
    onChange((v) => ({ ...v, file: { name: file.name, read } }));
  }

  return (
    <>
      <Field label="Posts you've written">
        <textarea
          value={value.text}
          onChange={(e) => {
            const text = e.target.value;
            onChange((v) => ({ ...v, text }));
          }}
          rows={rows}
          placeholder={"Paste a few posts that sound like you.\n\nSeparate each one with a blank line."}
          className={inputClass}
        />
      </Field>
      <Field label="Or a file" hint="A .txt, a .csv such as the one X Analytics exports, or data/tweets.js from the archive X gives you. It's read on this computer.">
        <input type="file" accept=".txt,.md,.csv,.js,.json" onChange={(e) => void choose(e.target)} className={fileClass} />
      </Field>
      {value.file && (
        <div className="flex">
          <RemovableTag label={`Remove ${value.file.name}`} onRemove={() => onChange((v) => ({ ...v, file: null }))}>
            {value.file.name}
          </RemovableTag>
        </div>
      )}
      {reading ? (
        <p role="status" className="flex items-center gap-1.5 text-[11px] text-ink2">
          <Spinner className="size-3" /> Reading the file…
        </p>
      ) : !given ? null : got.problem ? (
        <Notice tone="bad">{got.problem}</Notice>
      ) : (
        <p role="status" className="text-[11px] leading-4 text-ink2">
          {describeOwnPosts(got)}
        </p>
      )}
      {/* Pasted posts can hide that the file had none. */}
      {!reading && !got.problem && value.file?.read.problem && <Notice tone="bad">{`${value.file.name}: ${value.file.read.problem}`}</Notice>}
    </>
  );
}
