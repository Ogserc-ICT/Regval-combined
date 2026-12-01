import type { Metadata } from "next";
import Link from "next/link";
import { Badge, Button, Card, CardHeader, Input, Notice, PageHeader, Select, Table, Td, Th } from "@/components/ui";
import { isLocalDate, lagosDateTime } from "@/domain/dates";
import { requirePermission } from "@/server/auth/session";
import { all } from "@/server/db/connect";
import { db } from "@/server/db/client";
import { adminListConversations } from "@/server/services/messages";
import { listUsers } from "@/server/services/users";

export const metadata: Metadata = { title: "Messages (all staff)" };

const KIND = { direct: "Direct", group: "Group", submission: "Discussion" } as const;

export default async function AdminMessagesPage({ searchParams }: PageProps<"/admin/messages">) {
  const actor = await requirePermission("messages:admin");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const person = str("person");
  const q = str("q");
  const from = isLocalDate(str("from")) ? str("from") : "";
  const to = isLocalDate(str("to")) ? str("to") : "";
  const [rows, people] = await all(db, [() => adminListConversations(db, actor, { person, q, from, to }), () => listUsers(db)]);
  const filtered = !!(person || q || from || to);

  return (
    <>
      <PageHeader
        title="Messages (all staff)"
        description="Every conversation between staff. Opening one you are not in is recorded in the audit log, once a day per conversation. Deleted messages and earlier versions of edited ones are shown here."
      />
      <Notice tone="info" className="mb-4">
        Staff are told on the Messages screen that admins can read every conversation. Read a conversation only when there is a reason to, such as a complaint, an audit or a dispute.
      </Notice>
      <Card>
        <CardHeader
          title={filtered ? `${rows.length} conversation${rows.length === 1 ? "" : "s"} match` : "Conversations"}
          actions={
            <form className="flex flex-wrap items-end gap-2 max-sm:w-full max-sm:*:w-full" role="search">
              <Select name="person" defaultValue={person} className="w-48" aria-label="Person">
                <option value="">Anyone</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {!p.active || p.removedAt ? " (inactive)" : ""}
                  </option>
                ))}
              </Select>
              <Input name="q" defaultValue={q} placeholder="Words in a message" className="w-48" aria-label="Words in a message" />
              <Input name="from" type="date" defaultValue={from} className="w-38" aria-label="Sent on or after" title="Sent on or after" />
              <Input name="to" type="date" defaultValue={to} className="w-38" aria-label="Sent on or before" title="Sent on or before" />
              <Button type="submit" variant="secondary">
                Filter
              </Button>
              {filtered ? (
                <Link href="/admin/messages" className="self-center px-1 text-sm text-info hover:underline">
                  Clear
                </Link>
              ) : null}
            </form>
          }
        />
        <Table>
          <thead>
            <tr>
              <Th>Conversation</Th>
              <Th>Kind</Th>
              <Th>People</Th>
              <Th className="text-right">Messages</Th>
              <Th>Last activity (Lagos)</Th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <Td colSpan={5} className="py-10 text-center text-muted">
                  {filtered ? "No conversation matches." : "No conversations yet."}
                </Td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={r.id} className="hover:bg-surface-hover/50">
                  <Td>
                    <Link href={`/admin/messages/${r.id}`} className="font-medium text-info hover:underline">
                      {r.displayTitle || "Conversation"}
                    </Link>
                  </Td>
                  <Td>
                    <Badge tone={r.kind === "group" ? "info" : "neutral"}>{KIND[r.kind]}</Badge>
                  </Td>
                  <Td className="max-w-md text-muted">{r.people.join(", ")}</Td>
                  <Td className="tabular text-right">{r.messageCount}</Td>
                  <Td className="tabular whitespace-nowrap text-muted">{r.lastMessageAt ? lagosDateTime(new Date(r.lastMessageAt)) : "—"}</Td>
                </tr>
              ))
            )}
          </tbody>
        </Table>
        {rows.length === 300 ? <p className="px-5 py-3 text-xs text-faint">Showing the 300 most recent. Filter to narrow the list.</p> : null}
      </Card>
    </>
  );
}
