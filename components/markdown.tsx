"use client";

import { Copy, Check } from "lucide-react";
import { useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import type { Source } from "../lib/types";

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return <button type="button" className="icon-button" aria-label={label} title={state === "copied" ? "Copied" : state === "failed" ? "Clipboard unavailable" : label}
    onClick={async () => {
      try { await navigator.clipboard.writeText(value); setState("copied"); }
      catch { setState("failed"); }
      window.setTimeout(() => setState("idle"), 1600);
    }}>{state === "copied" ? <Check size={15} /> : <Copy size={15} />}</button>;
}

export function Markdown({ text, sources, openSource }: { text: string; sources: Source[]; openSource: (source: Source) => void }) {
  return <div className="markdown"><ReactMarkdown
    remarkPlugins={[remarkGfm, remarkMath]}
    rehypePlugins={[rehypeKatex, rehypeHighlight]}
    urlTransform={defaultUrlTransform}
    components={{
      img: ({ alt }) => <span>{alt}</span>,
      a: ({ href, children }) => {
        const number = href?.match(/^#source-(\d+)$/)?.[1];
        if (number) {
          const source = sources[Number(number) - 1];
          return source
            ? <button type="button" className="citation-link" title={source.name} onClick={() => openSource(source)}>{children}</button>
            : <span>{children}</span>;
        }
        return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
      },
      pre: ({ node, children }) => {
        function extract(child: NonNullable<typeof node>): string {
          return child.children.map(part => part.type === "text" ? part.value : part.type === "element" ? extract(part) : "").join("");
        }
        return <div className="code-block"><div className="code-header"><span>Code</span><CopyButton value={node ? extract(node) : ""} label="Copy code" /></div><pre>{children}</pre></div>;
      },
    }}
  >{text}</ReactMarkdown></div>;
}
