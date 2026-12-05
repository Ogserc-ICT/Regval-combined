/**
 * Sending email (Phase 13, docs/PLAN.md §11m). Two transports:
 *
 * - `graph`: Microsoft 365 through Microsoft Graph's sendMail, as the Commission's mailbox
 *   (client-credentials sign-in; the app holds only "Application Mail.Send", scoped in
 *   Exchange Online to that one mailbox, so it can send as it and read nothing). A copy is
 *   saved in the mailbox's Sent Items; replies and bounces arrive there as normal mail.
 * - `log`: writes the email to the server log and sends nothing (development and previews).
 *
 * sendMail answers 202 with no message id, so every email carries our own id in an
 * `X-OGSERC-Email-Id` header, which IT can find in the mailbox or a message trace.
 *
 * Nothing here touches the database: the email service records each send before and after.
 */
import { emailTransport, graphConfig, MAX_ATTACHMENT_BYTES, redirectAddress, type GraphConfig, type Transport } from "@/domain/email";

export type Attachment = { name: string; contentType: string; bytes: Uint8Array };

export type OutgoingEmail = {
  /** Our email record's id, sent as the X-OGSERC-Email-Id header. */
  trackingId: string;
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  attachments?: Attachment[];
};

export type SendOutcome = {
  transport: Transport;
  /** Microsoft's request-id for the call, for IT to trace it (Graph only). */
  requestId: string | null;
  /** Outside production, where every email went instead (EMAIL_REDIRECT_TO). */
  redirectedTo: string | null;
};

/** A send that did not go. `message` is for staff; `detail` is Microsoft's own words, for IT. */
export class MailError extends Error {
  readonly detail: string;
  constructor(message: string, detail = "") {
    super(message);
    this.name = "MailError";
    this.detail = detail;
  }
}

export type Mailer = {
  transport: Transport;
  /** The sending mailbox can be used (Graph: the app registration is set). */
  ready: boolean;
  /** Why it cannot send, when not ready. */
  notReady: string | null;
  send(email: OutgoingEmail): Promise<SendOutcome>;
};

type Fetch = typeof fetch;

/** When redirected, the real recipients go at the top of the text, and nobody else is mailed. */
function redirect(email: OutgoingEmail, to: string | null): OutgoingEmail {
  if (!to) return email;
  const head = [
    "[Test copy: this app is not the production deployment, so this email went only to " + to + ".]",
    `[Would have gone to: ${email.to.join(", ")}${email.cc.length ? `; CC: ${email.cc.join(", ")}` : ""}]`,
    "",
    "",
  ].join("\n");
  return { ...email, to: [to], cc: [], text: head + email.text };
}

function checkAttachments(email: OutgoingEmail) {
  const total = (email.attachments ?? []).reduce((n, a) => n + a.bytes.byteLength, 0);
  if (total > MAX_ATTACHMENT_BYTES) {
    throw new MailError(`The attachment is too large to email (${(total / 1_000_000).toFixed(1)} MB; the limit is ${(MAX_ATTACHMENT_BYTES / 1_000_000).toFixed(1)} MB).`);
  }
}

// ---------------------------------------------------------------- log

export function logMailer(env: NodeJS.ProcessEnv = process.env, log: (line: string) => void = console.info): Mailer {
  return {
    transport: "log",
    ready: true,
    notReady: null,
    async send(email) {
      checkAttachments(email);
      const e = redirect(email, redirectAddress(env));
      log(
        [
          `[email:log] ${e.trackingId} not sent (EMAIL_TRANSPORT=log)`,
          `  From: ${e.from}`,
          `  To: ${e.to.join(", ")}`,
          e.cc.length ? `  CC: ${e.cc.join(", ")}` : null,
          `  Subject: ${e.subject}`,
          ...(e.attachments ?? []).map((a) => `  Attachment: ${a.name} (${a.contentType}, ${a.bytes.byteLength} bytes)`),
        ]
          .filter(Boolean)
          .join("\n"),
      );
      return { transport: "log", requestId: null, redirectedTo: e === email ? null : e.to[0] };
    },
  };
}

// ---------------------------------------------------------------- Microsoft Graph

const tokens = new Map<string, { token: string; expires: number }>();

/** Forget cached tokens (tests). */
export function clearGraphTokens() {
  tokens.clear();
}

async function graphToken(config: GraphConfig, fetchImpl: Fetch): Promise<string> {
  const key = `${config.tenantId}:${config.clientId}`;
  const cached = tokens.get(key);
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  let res: Response;
  try {
    res = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        scope: "https://graph.microsoft.com/.default",
        grant_type: "client_credentials",
      }),
    });
  } catch (e) {
    throw new MailError("Could not reach Microsoft 365 to sign in. Try again in a minute.", String(e));
  }
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    const detail = [body.error, body.error_description?.split("\r\n")[0]].filter(Boolean).join(": ") || `HTTP ${res.status}`;
    const code = body.error_description?.match(/AADSTS\d+/)?.[0] ?? "";
    const message =
      code === "AADSTS7000222"
        ? "The app's Microsoft 365 client secret has expired. An admin must create a new one in Microsoft Entra and update MS_CLIENT_SECRET in Vercel."
        : code === "AADSTS7000215" || body.error === "invalid_client"
          ? "Microsoft 365 refused the app's client secret. Check MS_CLIENT_ID and MS_CLIENT_SECRET in Vercel."
          : code === "AADSTS700016" || body.error === "unauthorized_client"
            ? "Microsoft 365 does not know this app. Check MS_CLIENT_ID and MS_TENANT_ID in Vercel."
            : code === "AADSTS90002" || code === "AADSTS900023"
              ? "Microsoft 365 does not know this tenant. Check MS_TENANT_ID in Vercel."
              : "Microsoft 365 sign-in failed.";
    throw new MailError(message, detail);
  }
  tokens.set(key, { token: body.access_token, expires: Date.now() + (body.expires_in ?? 3600) * 1000 });
  return body.access_token;
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

export function graphMessage(email: OutgoingEmail) {
  const who = (a: string) => ({ emailAddress: { address: a } });
  return {
    message: {
      subject: email.subject,
      body: { contentType: "Text", content: email.text },
      toRecipients: email.to.map(who),
      ccRecipients: email.cc.map(who),
      internetMessageHeaders: [{ name: "X-OGSERC-Email-Id", value: email.trackingId }],
      attachments: (email.attachments ?? []).map((a) => ({
        "@odata.type": "#microsoft.graph.fileAttachment",
        name: a.name,
        contentType: a.contentType,
        contentBytes: base64(a.bytes),
      })),
    },
    saveToSentItems: true,
  };
}

function graphFailure(status: number, code: string, msg: string, from: string): string {
  if (status === 401) return "Microsoft 365 did not accept the app's sign-in. Check the app registration in Microsoft Entra.";
  if (status === 403 || code === "ErrorAccessDenied")
    return `Microsoft 365 does not allow the app to send as ${from}. The tenant admin must give the app "Application Mail.Send" over a scope that includes this mailbox (docs/GO-LIVE.md §6).`;
  if (status === 404 || code === "ErrorInvalidUser" || code === "MailboxNotEnabledForRESTAPI" || code === "ResourceNotFound")
    return `Microsoft 365 has no mailbox ${from}. Check the sending mailbox under Admin › Email.`;
  if (status === 429) return "Microsoft 365 is busy (too many requests). Try again in a minute.";
  if (code === "ErrorInvalidRecipients" || /recipient/i.test(msg)) return "Microsoft 365 refused one of the addresses. Check To and CC.";
  if (code === "ErrorMessageSizeExceeded" || status === 413) return "The email is too large for Microsoft 365.";
  if (status >= 500) return "Microsoft 365 had a problem and did not send the email. Try again in a minute.";
  return "Microsoft 365 did not send the email.";
}

export function graphMailer(config: GraphConfig, env: NodeJS.ProcessEnv = process.env, fetchImpl: Fetch = fetch): Mailer {
  return {
    transport: "graph",
    ready: true,
    notReady: null,
    async send(email) {
      checkAttachments(email);
      const e = redirect(email, redirectAddress(env));
      const token = await graphToken(config, fetchImpl);
      let res: Response;
      try {
        res = await fetchImpl(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(e.from)}/sendMail`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(graphMessage(e)),
        });
      } catch (err) {
        throw new MailError("Could not reach Microsoft 365. The email was not sent; try again in a minute.", String(err));
      }
      const requestId = res.headers.get("request-id");
      if (res.status !== 202 && !res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
        const code = body.error?.code ?? "";
        const msg = body.error?.message ?? "";
        if (res.status === 401) tokens.delete(`${config.tenantId}:${config.clientId}`);
        throw new MailError(graphFailure(res.status, code, msg, e.from), [`HTTP ${res.status}`, code, msg, requestId && `request-id ${requestId}`].filter(Boolean).join(" · "));
      }
      return { transport: "graph", requestId, redirectedTo: e === email ? null : e.to[0] };
    },
  };
}

/** A Graph mailer that is not set up: every send fails with what is missing. */
function unconfiguredGraph(missing: string[]): Mailer {
  const why = `Email through Microsoft 365 is not set up: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not set in Vercel (docs/GO-LIVE.md §6).`;
  return {
    transport: "graph",
    ready: false,
    notReady: why,
    async send() {
      throw new MailError(why);
    },
  };
}

/** The mailer for this deployment (see emailTransport). */
export function getMailer(env: NodeJS.ProcessEnv = process.env): Mailer {
  if (emailTransport(env) === "log") return logMailer(env);
  const { config, missing } = graphConfig(env);
  return config ? graphMailer(config, env) : unconfiguredGraph(missing);
}
