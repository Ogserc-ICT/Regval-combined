import { FileText, Users } from "lucide-react";
import { cn } from "@/lib/cn";
import { initials } from "@/lib/messages-format";

/** A person's initials; a group or a record's discussion shows an icon instead. */
export function Avatar({ name, group, discussion, size = "md" }: { name: string; group?: boolean; discussion?: boolean; size?: "sm" | "md" }) {
  const icon = size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full font-semibold",
        size === "sm" ? "h-7 w-7 text-[10px]" : "h-10 w-10 text-xs",
        discussion ? "bg-warn-soft text-warn" : group ? "bg-info-soft text-info" : "bg-accent-soft text-accent",
      )}
    >
      {discussion ? <FileText className={icon} /> : group ? <Users className={icon} /> : initials(name)}
    </span>
  );
}
