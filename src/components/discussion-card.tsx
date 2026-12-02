import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { lagosDateTime } from "@/domain/dates";
import type { DiscussionSummary } from "@/lib/messages";

/** The newest message in a record's discussion and how many there are (12b), on its Summary. */
export function DiscussionCard({ summary, href }: { summary: DiscussionSummary; href: string }) {
  const { count, last, following, followers } = summary;
  return (
    <Card className="mt-6">
      <CardHeader
        title="Discussion"
        description={count ? `${count} message${count === 1 ? "" : "s"} · ${followers} following${following ? ", you included" : ""}` : "No messages yet"}
        actions={
          <Link href={href} className="text-sm text-info hover:underline">
            {count ? "Open the discussion" : "Start the discussion"}
          </Link>
        }
      />
      {last ? (
        <CardBody className="text-sm">
          <p className="text-xs text-muted">
            <span className="font-medium text-text">{last.senderName}</span> · {lagosDateTime(new Date(last.createdAt))}
          </p>
          <p className="mt-1 line-clamp-3 whitespace-pre-wrap wrap-break-word">{last.body}</p>
        </CardBody>
      ) : null}
    </Card>
  );
}
