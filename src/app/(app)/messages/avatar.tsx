import { Users } from "lucide-react";
import { cn } from "@/lib/cn";
import { initials } from "@/lib/messages-format";

export function Avatar({ name, group, size = "md" }: { name: string; group?: boolean; size?: "sm" | "md" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full font-semibold",
        size === "sm" ? "h-7 w-7 text-[10px]" : "h-10 w-10 text-xs",
        group ? "bg-info-soft text-info" : "bg-accent-soft text-accent",
      )}
    >
      {group ? <Users className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} /> : initials(name)}
    </span>
  );
}
