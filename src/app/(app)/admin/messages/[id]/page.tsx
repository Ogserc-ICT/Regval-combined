import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment } from "react";
import { Badge, Card, CardHeader, PageHeader } from "@/components/ui";
import { lagosDateTime } from "@/domain/dates";
import { cn } from "@/lib/cn";
import { dayLabel, lagosDayKey } from "@/lib/messages-format";
import { MessageText } from "@/components/message-text";
import { formatBytes } from "@/domain/files";
import { messageFileHref } from "@/lib/messages";
import { requirePermission } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { ServiceError } from "@/server/errors";
import { adminLoadConversation, staffDirectory } from "@/server/services/messages";
import { AdminDeleteMessage, AdminGroupButton } from "./admin-controls";

export const metadata: Metadata = { title: "Conversation (admin)" };

const KIND = { direct: "Direct chat", group: "Group", submission: "Discussion" } as const;

export default async function AdminConversationPage({ params, searchParams }: PageProps<"/admin/messages/[id]">) {
  const actor = await requirePermission("messages:admin");
  const { id } = await params;
  const sp = await searchParams;
  const before = typeof sp.before === "string" && /^\d+$/.test(sp.before) ? Number(sp.before) : undefined;
  let data;
  try {
    data = await adminLoadConversation(db, actor, id, { before });
  } catch (e) {
    if (e instanceof ServiceError && e.kind === "not_found") notFound();
    throw e;
  }
  const { conversation: c, messages, hasOlder } = data;
  const staff = c.kind === "group" ? await staffDirectory(db, actor) : [];
  const title = c.kind === "direct" ? c.members.map((m) => m.name).join(" and ") : c.displayTitle;

  return (
    <>
      <PageHeader
        title={title}
        description={
          <>
            <Link href="/admin/messages" className="text-info hover:underline">
              ← All conversations
            </Link>
            {c.kind === "submission" ? (
              <>
                {" · "}
                {c.subject ? (
                  <Link href={c.subject.href} className="text-info hover:underline">
                    Open the record
                  </Link>
                ) : (
                  "The record was deleted"
                )}
              </>
            ) : c.me.member ? null : (
              " · You are not in this conversation; reading it is recorded in the audit log."
            )}
          </>
        }
        actions={c.kind === "group" ? <AdminGroupButton meId={actor.id} conversation={c} staff={staff} /> : null}
      />
      <div className="grid gap-4 lg:grid-cols-[1fr_16rem]">
        <Card>
          <CardHeader title="Messages" description="Oldest first. Times are Lagos time." />
          <div className="px-4 py-3 sm:px-5">
            {hasOlder && messages.length ? (
              <p className="mb-3 text-center">
                <Link href={`/admin/messages/${id}?before=${messages[0].id}`} className="text-sm text-info hover:underline">
                  ← Earlier messages
                </Link>
              </p>
            ) : null}
            {before ? (
              <p className="mb-3 text-center">
                <Link href={`/admin/messages/${id}`} className="text-sm text-info hover:underline">
                  Latest messages →
                </Link>
              </p>
            ) : null}
            {messages.length === 0 ? <p className="py-8 text-center text-sm text-muted">No messages.</p> : null}
            <ol className="space-y-3">
              {messages.map((m, i) => {
                const newDay = i === 0 || lagosDayKey(messages[i - 1].createdAt) !== lagosDayKey(m.createdAt);
                return (
                  <Fragment key={m.id}>
                    {newDay ? (
                      <li className="flex items-center gap-3 pt-2 text-[11px] font-medium text-faint" role="separator">
                        <span className="h-px flex-1 bg-border" />
                        {dayLabel(m.createdAt)}
                        <span className="h-px flex-1 bg-border" />
                      </li>
                    ) : null}
                    {m.kind === "system" ? (
                      <li className="text-center text-xs text-faint">
                        {m.body} · {lagosDateTime(new Date(m.createdAt))}
                      </li>
                    ) : (
                      <li className={cn("rounded-lg border px-3 py-2", m.deleted ? "border-dashed border-danger/40 bg-danger-soft/30" : "border-border")}>
                        <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                          <span className="font-semibold text-text">{m.senderName}</span>
                          <span className="tabular text-faint">{lagosDateTime(new Date(m.createdAt))}</span>
                          {m.editedAt ? <Badge tone="info">edited {lagosDateTime(new Date(m.editedAt))}</Badge> : null}
                          {m.deleted ? <Badge tone="danger">deleted by {m.deletedByName ?? "?"}</Badge> : null}
                          <span className="ml-auto">{!m.deleted ? <AdminDeleteMessage id={m.id} sender={m.senderName} /> : null}</span>
                        </div>
                        {m.replyTo ? (
                          <p className="mt-1 border-l-2 border-border pl-2 text-xs text-muted">
                            Replying to {m.replyTo.senderName}: {m.replyTo.body ?? "a deleted message"}
                          </p>
                        ) : null}
                        {m.deleted ? (
                          m.deletedBody && <p className="mt-1 whitespace-pre-wrap wrap-break-word text-sm text-muted line-through decoration-danger/40">{m.deletedBody}</p>
                        ) : (
                          m.body && <MessageText body={m.body} links={m.links} mentions={m.mentions} className="mt-1 text-sm" />
                        )}
                        {m.files.length ? (
                          <ul className="mt-1.5 flex flex-wrap gap-1.5">
                            {m.files.map((f) => (
                              <li key={f.id}>
                                <a href={messageFileHref(f.id)} target="_blank" rel="noopener" className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs text-info hover:bg-surface-hover">
                                  {f.name} <span className="text-faint">· {formatBytes(f.size)}</span>
                                </a>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {m.deleted && m.deletedReason ? <p className="mt-1 text-xs text-danger">Reason: {m.deletedReason}</p> : null}
                        {m.earlierVersions?.length ? (
                          <details className="mt-1 text-xs text-muted">
                            <summary className="cursor-pointer select-none text-info">Earlier version{m.earlierVersions.length > 1 ? "s" : ""}</summary>
                            <ol className="mt-1 space-y-1 border-l-2 border-border pl-2">
                              {m.earlierVersions.map((v, k) => (
                                <li key={k}>
                                  <span className="whitespace-pre-wrap">{v.body}</span> <span className="text-faint">(replaced {lagosDateTime(new Date(v.editedAt))})</span>
                                </li>
                              ))}
                            </ol>
                          </details>
                        ) : null}
                      </li>
                    )}
                  </Fragment>
                );
              })}
            </ol>
          </div>
        </Card>
        <Card className="self-start">
          <CardHeader title={KIND[c.kind]} />
          <ul className="px-4 py-3 text-sm sm:px-5">
            {c.members.map((m) => (
              <li key={m.userId} className="py-1">
                {m.name}
                {m.userId === c.createdById ? <span className="text-faint"> · started it</span> : null}
                {m.left ? <span className="text-faint"> · left</span> : null}
                {!m.active ? <span className="text-warn"> · inactive</span> : null}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
