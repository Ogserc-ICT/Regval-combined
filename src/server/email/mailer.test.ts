/** The Microsoft Graph transport against a fake fetch: no network. */
import { beforeEach, describe, expect, it } from "vitest";
import { clearGraphTokens, getMailer, graphMailer, logMailer, MailError, type OutgoingEmail } from "./mailer";

const config = { tenantId: "tenant-1", clientId: "client-1", clientSecret: "secret" };
const email: OutgoingEmail = {
  trackingId: "11111111-2222-3333-4444-555555555555",
  from: "registration@ogserc.org.ng",
  to: ["officer@operator.ng"],
  cc: ["head@ogserc.org.ng"],
  subject: "Acknowledgement",
  text: "Dear Sir,\nPlease find attached.",
  attachments: [{ name: "ack.pdf", contentType: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) }],
};

type Call = { url: string; init: RequestInit };

function fakeFetch(answers: ((call: Call) => Response)[]) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    const next = answers.shift();
    if (!next) throw new Error(`unexpected call to ${call.url}`);
    return next(call);
  }) as typeof fetch;
  return { f, calls };
}

const token = () => Response.json({ access_token: "tok", expires_in: 3600 });
const accepted = () => new Response(null, { status: 202, headers: { "request-id": "req-1" } });
const prodEnv = { VERCEL_ENV: "production" } as unknown as NodeJS.ProcessEnv;

beforeEach(() => clearGraphTokens());

describe("graphMailer", () => {
  it("signs in with client credentials and sends as the mailbox, saving to Sent Items", async () => {
    const { f, calls } = fakeFetch([token, accepted]);
    const out = await graphMailer(config, prodEnv, f).send(email);
    expect(out).toEqual({ transport: "graph", requestId: "req-1", redirectedTo: null });

    expect(calls[0].url).toBe("https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token");
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(Object.fromEntries(form)).toEqual({ client_id: "client-1", client_secret: "secret", scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" });

    expect(calls[1].url).toBe("https://graph.microsoft.com/v1.0/users/registration%40ogserc.org.ng/sendMail");
    expect((calls[1].init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    const body = JSON.parse(String(calls[1].init.body));
    expect(body.saveToSentItems).toBe(true);
    expect(body.message.toRecipients).toEqual([{ emailAddress: { address: "officer@operator.ng" } }]);
    expect(body.message.ccRecipients).toEqual([{ emailAddress: { address: "head@ogserc.org.ng" } }]);
    expect(body.message.body).toEqual({ contentType: "Text", content: email.text });
    expect(body.message.internetMessageHeaders).toEqual([{ name: "X-OGSERC-Email-Id", value: email.trackingId }]);
    expect(body.message.attachments).toEqual([{ "@odata.type": "#microsoft.graph.fileAttachment", name: "ack.pdf", contentType: "application/pdf", contentBytes: "JVBERg==" }]);
  });

  it("reuses the token until it nearly expires", async () => {
    const { f, calls } = fakeFetch([token, accepted, accepted]);
    const m = graphMailer(config, prodEnv, f);
    await m.send(email);
    await m.send(email);
    expect(calls.map((c) => c.url.split("/")[2])).toEqual(["login.microsoftonline.com", "graph.microsoft.com", "graph.microsoft.com"]);
  });

  it("explains an expired client secret", async () => {
    const { f } = fakeFetch([() => Response.json({ error: "invalid_client", error_description: "AADSTS7000222: The provided client secret keys are expired.\r\nTrace ID: x" }, { status: 401 })]);
    const err = await graphMailer(config, prodEnv, f).send(email).catch((e) => e);
    expect(err).toBeInstanceOf(MailError);
    expect(err.message).toMatch(/client secret has expired/);
    expect(err.detail).toBe("invalid_client: AADSTS7000222: The provided client secret keys are expired.");
  });

  it("explains a mailbox the app may not send as", async () => {
    const { f } = fakeFetch([token, () => Response.json({ error: { code: "ErrorAccessDenied", message: "Access is denied." } }, { status: 403, headers: { "request-id": "req-9" } })]);
    const err = await graphMailer(config, prodEnv, f).send(email).catch((e) => e);
    expect(err.message).toMatch(/does not allow the app to send as registration@ogserc.org.ng/);
    expect(err.detail).toBe("HTTP 403 · ErrorAccessDenied · Access is denied. · request-id req-9");
  });

  it("refuses an attachment too large for sendMail before calling Microsoft", async () => {
    const { f, calls } = fakeFetch([]);
    const big = { ...email, attachments: [{ name: "big.pdf", contentType: "application/pdf", bytes: new Uint8Array(3_000_000) }] };
    await expect(graphMailer(config, prodEnv, f).send(big)).rejects.toThrow(/too large to email/);
    expect(calls).toHaveLength(0);
  });

  it("outside production, sends only to EMAIL_REDIRECT_TO with the real recipients written at the top", async () => {
    const { f, calls } = fakeFetch([token, accepted]);
    const out = await graphMailer(config, { VERCEL_ENV: "preview", EMAIL_REDIRECT_TO: "tester@ogserc.org.ng" } as unknown as NodeJS.ProcessEnv, f).send(email);
    expect(out.redirectedTo).toBe("tester@ogserc.org.ng");
    const body = JSON.parse(String(calls[1].init.body));
    expect(body.message.toRecipients).toEqual([{ emailAddress: { address: "tester@ogserc.org.ng" } }]);
    expect(body.message.ccRecipients).toEqual([]);
    expect(body.message.body.content).toMatch(/^\[Test copy.*\]\n\[Would have gone to: officer@operator.ng; CC: head@ogserc.org.ng\]\n\nDear Sir/);
  });
});

describe("getMailer", () => {
  it("logs outside production and sends nothing", async () => {
    const lines: string[] = [];
    const m = logMailer({} as unknown as NodeJS.ProcessEnv, (l) => lines.push(l));
    expect(await m.send(email)).toEqual({ transport: "log", requestId: null, redirectedTo: null });
    expect(lines[0]).toMatch(/not sent \(EMAIL_TRANSPORT=log\)[\s\S]*To: officer@operator.ng[\s\S]*Attachment: ack.pdf/);
    expect(getMailer({ VERCEL_ENV: "preview" } as unknown as NodeJS.ProcessEnv).transport).toBe("log");
  });

  it("on production without the app registration, is not ready and says what is missing", async () => {
    const m = getMailer({ VERCEL_ENV: "production", MS_TENANT_ID: "t" } as unknown as NodeJS.ProcessEnv);
    expect(m.ready).toBe(false);
    expect(m.notReady).toMatch(/MS_CLIENT_ID, MS_CLIENT_SECRET are not set/);
    await expect(m.send(email)).rejects.toBeInstanceOf(MailError);
  });
});
