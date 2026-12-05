/**
 * Email rules (Phase 13, docs/PLAN.md §11m): recipients, which transport sends, and the
 * Microsoft 365 client secret's expiry. Pure: no I/O, no environment reads except through
 * the `env` argument.
 */
import { z } from "zod";
import { diffDays, isLocalDate, type LocalDate } from "./dates";

/** To and CC together. */
export const MAX_RECIPIENTS = 10;

/**
 * Microsoft Graph's sendMail takes the attachment inside a request of at most 4 MB, and
 * base64 makes it a third bigger; the Commission's PDFs are well under this.
 */
export const MAX_ATTACHMENT_BYTES = 2_800_000;

export const SUBJECT_MAX = 250;
export const BODY_MAX = 20_000;

/** Warn this many days before the Microsoft 365 client secret expires. */
export const SECRET_WARN_DAYS = 30;

const address = z.email();

export function isEmailAddress(s: string): boolean {
  return address.safeParse(s.trim()).success;
}

/** "a@x.ng; b@y.ng, c@z.ng" or one per line → trimmed, lower-cased, de-duplicated addresses. */
export function splitAddresses(input: string | readonly string[]): string[] {
  const parts = typeof input === "string" ? input.split(/[\s,;]+/) : input.flatMap((s) => s.split(/[\s,;]+/));
  const out: string[] = [];
  for (const p of parts) {
    const a = p.trim().toLowerCase();
    if (a && !out.includes(a)) out.push(a);
  }
  return out;
}

export type RecipientCheck = { to: string[]; cc: string[]; problems: { field: "to" | "cc"; message: string }[] };

/**
 * Checks To and CC: at least one To, every address well formed, at most MAX_RECIPIENTS in
 * all. An address in both keeps only its To.
 */
export function checkRecipients(toInput: string | readonly string[], ccInput: string | readonly string[]): RecipientCheck {
  const to = splitAddresses(toInput);
  const cc = splitAddresses(ccInput).filter((a) => !to.includes(a));
  const problems: RecipientCheck["problems"] = [];
  if (!to.length) problems.push({ field: "to", message: "Enter at least one address to send to." });
  const badTo = to.filter((a) => !isEmailAddress(a));
  const badCc = cc.filter((a) => !isEmailAddress(a));
  if (badTo.length) problems.push({ field: "to", message: `Not an email address: ${badTo.join(", ")}.` });
  if (badCc.length) problems.push({ field: "cc", message: `Not an email address: ${badCc.join(", ")}.` });
  if (to.length + cc.length > MAX_RECIPIENTS) {
    problems.push({ field: cc.length ? "cc" : "to", message: `At most ${MAX_RECIPIENTS} addresses in all (To and CC); there are ${to.length + cc.length}.` });
  }
  return { to, cc, problems };
}

export type Transport = "graph" | "log";

/**
 * Which transport sends: EMAIL_TRANSPORT when set to graph or log; otherwise Graph on the
 * production deployment and the log everywhere else, so development and previews never
 * email an operator by accident.
 */
export function emailTransport(env: NodeJS.ProcessEnv): Transport {
  const set = env.EMAIL_TRANSPORT?.trim().toLowerCase();
  if (set === "graph" || set === "log") return set;
  return env.VERCEL_ENV === "production" ? "graph" : "log";
}

export type GraphConfig = { tenantId: string; clientId: string; clientSecret: string };

/** The Microsoft 365 app registration, or the names of the variables still missing. */
export function graphConfig(env: NodeJS.ProcessEnv): { config: GraphConfig | null; missing: string[] } {
  const tenantId = env.MS_TENANT_ID?.trim() ?? "";
  const clientId = env.MS_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.MS_CLIENT_SECRET?.trim() ?? "";
  const missing = [!tenantId && "MS_TENANT_ID", !clientId && "MS_CLIENT_ID", !clientSecret && "MS_CLIENT_SECRET"].filter(Boolean) as string[];
  return { config: missing.length ? null : { tenantId, clientId, clientSecret }, missing };
}

/**
 * Outside production every email can be sent to one address instead (EMAIL_REDIRECT_TO), so a
 * preview can try Microsoft 365 without mailing an operator. Ignored in production.
 */
export function redirectAddress(env: NodeJS.ProcessEnv): string | null {
  if (env.VERCEL_ENV === "production") return null;
  const a = env.EMAIL_REDIRECT_TO?.trim().toLowerCase();
  return a && isEmailAddress(a) ? a : null;
}

export type SecretExpiry =
  | { state: "unknown" }
  | { state: "invalid"; value: string }
  | { state: "ok" | "soon" | "expired"; on: LocalDate; days: number };

/** MS_CLIENT_SECRET_EXPIRES (YYYY-MM-DD) against today in Lagos. */
export function secretExpiry(value: string | undefined, today: LocalDate): SecretExpiry {
  const v = value?.trim();
  if (!v) return { state: "unknown" };
  if (!isLocalDate(v)) return { state: "invalid", value: v };
  // Calendar days from today to the expiry (negative once past). The secret works through its expiry date.
  const days = diffDays(today, v);
  if (days < 0) return { state: "expired", on: v, days };
  return { state: days <= SECRET_WARN_DAYS ? "soon" : "ok", on: v, days };
}
