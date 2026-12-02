import Link from "next/link";
import { cn } from "@/lib/cn";
import type { MentionItem } from "@/lib/messages";
import { segments } from "@/lib/message-text";

/**
 * A message's plain text with its reference numbers as links (only those that
 * exist) and its @mentions marked (12b). Never renders HTML from the text.
 */
export function MessageText({
  body,
  links,
  mentions,
  meId,
  onAccent,
  className,
}: {
  body: string;
  links?: Record<string, string>;
  mentions?: MentionItem[];
  meId?: string;
  /** On the sender's own (accent) bubble: links and mentions in the bubble's text colour. */
  onAccent?: boolean;
  className?: string;
}) {
  return (
    <p className={cn("whitespace-pre-wrap wrap-break-word", className)}>
      {segments(body, links, mentions).map((s, i) =>
        s.kind === "text" ? (
          s.text
        ) : s.kind === "link" ? (
          <Link key={i} href={s.href} className={cn("font-mono text-[0.92em] underline underline-offset-2", onAccent ? "decoration-current/60 hover:decoration-current" : "text-info decoration-info/40 hover:decoration-info")}>
            {s.text}
          </Link>
        ) : (
          <span
            key={i}
            className={cn(
              "rounded px-0.5 font-medium",
              onAccent ? "bg-black/15" : s.userId === meId ? "bg-warn-soft text-warn" : "bg-info-soft text-info",
            )}
          >
            {s.text}
          </span>
        ),
      )}
    </p>
  );
}
