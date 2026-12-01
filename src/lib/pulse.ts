/** Shapes shared by the pulse/notifications endpoints and the browser (docs/PLAN.md §11f). */
import type { MessagesPulse } from "./messages";

export type NotificationItem = {
  id: string;
  title: string;
  body: string | null;
  reference: string | null;
  href: string;
  actorName: string | null;
  /** ISO timestamp. */
  createdAt: string;
  read: boolean;
};

/** `msgs`: unread messages (Phase 12). Messages do not move `v`, so they never re-render pages. */
export type Pulse = { v: number; unread: number; newest: NotificationItem | null; msgs: MessagesPulse };

/** Fired on window after every successful poll, so the bell can react without polling itself. */
export const PULSE_EVENT = "ogserc:pulse";

/** Dispatch on window to poll now (e.g. after reading messages, so the badge drops at once). */
export const PULSE_NOW_EVENT = "ogserc:pulse-now";
