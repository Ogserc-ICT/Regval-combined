/** Shapes shared by the messaging service, its endpoints and the browser (docs/PLAN.md §11l). */

/** The sender may change a message for this long after sending it. */
export const EDIT_WINDOW_MS = 10 * 60 * 1000;
export const MESSAGE_MAX = 4000;
export const GROUP_TITLE_MAX = 80;
/** People in a group, its creator included. */
export const GROUP_MIN = 2;
export const GROUP_MAX = 30;
/** Messages shown when a conversation opens, and per "Load older". */
export const PAGE_SIZE = 50;

export type ConversationKind = "direct" | "group" | "submission";

/** What a discussion (kind "submission") belongs to (12b). */
export type SubjectType = "submission" | "own_use";

/** The record a discussion is about, as shown to staff. */
export type Subject = { type: SubjectType; id: string; reference: string; name: string; href: string };

/** Where a record's discussion is shown. */
export const discussionHref = (type: SubjectType, id: string) => (type === "submission" ? `/register/${id}?tab=discussion` : `/own-use/${id}?tab=discussion#discussion`);

export type MentionItem = { id: string; name: string };

/** A file sent with a message (12c), opened through /api/message-files/{id}. */
export type MessageFileItem = { id: string; name: string; contentType: string; size: number };
export const messageFileHref = (id: string, download = false) => `/api/message-files/${id}${download ? "?download=1" : ""}`;

/** A file the browser has put in the Blob store, to send with a message. */
export type AttachmentRef = { pathname: string; fileName: string };

export type MessageItem = {
  id: number;
  kind: "text" | "system";
  senderId: string;
  senderName: string;
  /** Null once deleted (an admin reading the conversation sees `deletedBody`). */
  body: string | null;
  /** ISO timestamps. */
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  deletedByName: string | null;
  /** Admin view only. */
  deletedReason?: string | null;
  deletedBody?: string | null;
  earlierVersions?: { body: string; editedAt: string }[];
  replyTo: { id: number; senderName: string; body: string | null } | null;
  /** People @mentioned in it (12b). */
  mentions: MentionItem[];
  /** Files sent with it (12c); none once deleted, except for an admin reading. */
  files: MessageFileItem[];
  /** Reference numbers in it that exist, upper-cased, and where each leads (12b). */
  links: Record<string, string>;
  rev: number;
};

export type MemberItem = {
  userId: string;
  name: string;
  /** False when the account is switched off or removed. */
  active: boolean;
  /** Left the group or was removed from it. */
  left: boolean;
  lastReadMessageId: number;
};

export type ConversationView = {
  id: string;
  kind: ConversationKind;
  title: string | null;
  /** What the conversation is called on screen: the group's title, or the other person's name. */
  displayTitle: string;
  createdById: string | null;
  /** Where the conversation is read: /messages/{id}, or the record's Discussion tab. */
  href: string;
  /** Discussions only: the record. Null when the record is gone. */
  subject: Subject | null;
  /** In a discussion, the people following it. */
  members: MemberItem[];
  /** The viewer's own place in it. In a discussion, member and not left = following. */
  me: { member: boolean; left: boolean; muted: boolean; lastReadMessageId: number };
  /** Rename, add and remove people: the group's creator, or an admin. */
  canManage: boolean;
  /** The viewer may read but not post (an admin reading, or someone who has left). */
  readOnly: boolean;
  readOnlyReason: string | null;
};

export type ConversationSummary = {
  id: string;
  kind: ConversationKind;
  displayTitle: string;
  href: string;
  /** Names of the other people (for a group's second line). */
  others: string[];
  last: { senderName: string; body: string | null; kind: "text" | "system"; createdAt: string; mine: boolean } | null;
  lastMessageAt: string | null;
  unread: number;
  muted: boolean;
  left: boolean;
};

export type MessagesPage = { conversation: ConversationView; messages: MessageItem[]; hasOlder: boolean; rev: number };
export type MessageChanges = { conversation: ConversationView; messages: MessageItem[]; rev: number };

/** The newest unread message, for the chime and the system pop-up. */
export type MessageAlert = { id: number; conversationId: string; senderName: string; title: string; preview: string; href: string };
export type MessagesPulse = { unread: number; newest: MessageAlert | null };

export type StaffOption = { id: string; name: string; roles: string };

/** A record's Discussion tab: the record, and its conversation once someone has posted or followed. */
export type DiscussionPage = { subject: Subject; page: MessagesPage | null };

/** For the record's Summary and the tab's count. */
export type DiscussionSummary = {
  count: number;
  last: { senderName: string; body: string | null; createdAt: string } | null;
  following: boolean;
  followers: number;
};

export const conversationHref = (id: string) => `/messages/${id}`;

/** Fired on window by an open conversation when its messages change, so the list's last lines follow. */
export const LIST_STALE_EVENT = "ogserc:messages-list-stale";
