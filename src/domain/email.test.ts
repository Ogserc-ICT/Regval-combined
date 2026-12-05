import { describe, expect, it } from "vitest";
import { checkRecipients, emailTransport, graphConfig, MAX_RECIPIENTS, redirectAddress, secretExpiry, splitAddresses } from "./email";

describe("splitAddresses", () => {
  it("splits on commas, semicolons and whitespace, lower-cases and de-duplicates", () => {
    expect(splitAddresses(" A@x.ng; b@y.ng,\nc@z.ng  a@X.ng ")).toEqual(["a@x.ng", "b@y.ng", "c@z.ng"]);
    expect(splitAddresses(["a@x.ng, b@y.ng", "B@y.ng"])).toEqual(["a@x.ng", "b@y.ng"]);
    expect(splitAddresses("")).toEqual([]);
  });
});

describe("checkRecipients", () => {
  it("needs one To", () => {
    expect(checkRecipients("", "a@x.ng").problems).toEqual([{ field: "to", message: "Enter at least one address to send to." }]);
  });
  it("names every bad address", () => {
    const r = checkRecipients("ok@x.ng, nope", "also-bad@, fine@y.ng");
    expect(r.problems.map((p) => p.message)).toEqual(["Not an email address: nope.", "Not an email address: also-bad@."]);
  });
  it("drops a CC that is also a To", () => {
    const r = checkRecipients("a@x.ng", "A@x.ng; b@y.ng");
    expect(r).toEqual({ to: ["a@x.ng"], cc: ["b@y.ng"], problems: [] });
  });
  it(`allows at most ${MAX_RECIPIENTS} addresses in all`, () => {
    const cc = Array.from({ length: MAX_RECIPIENTS }, (_, i) => `c${i}@x.ng`);
    expect(checkRecipients("a@x.ng", cc).problems[0]?.message).toBe(`At most ${MAX_RECIPIENTS} addresses in all (To and CC); there are ${MAX_RECIPIENTS + 1}.`);
  });
});

describe("emailTransport", () => {
  it("sends through Graph only on production unless set", () => {
    expect(emailTransport({ VERCEL_ENV: "production" } as unknown as NodeJS.ProcessEnv)).toBe("graph");
    expect(emailTransport({ VERCEL_ENV: "preview" } as unknown as NodeJS.ProcessEnv)).toBe("log");
    expect(emailTransport({} as unknown as NodeJS.ProcessEnv)).toBe("log");
    expect(emailTransport({ EMAIL_TRANSPORT: "Graph" } as unknown as NodeJS.ProcessEnv)).toBe("graph");
    expect(emailTransport({ VERCEL_ENV: "production", EMAIL_TRANSPORT: "log" } as unknown as NodeJS.ProcessEnv)).toBe("log");
    expect(emailTransport({ VERCEL_ENV: "production", EMAIL_TRANSPORT: "smtp" } as unknown as NodeJS.ProcessEnv)).toBe("graph");
  });
});

describe("graphConfig", () => {
  it("lists what is missing", () => {
    expect(graphConfig({ MS_TENANT_ID: "t" } as unknown as NodeJS.ProcessEnv)).toEqual({ config: null, missing: ["MS_CLIENT_ID", "MS_CLIENT_SECRET"] });
    expect(graphConfig({ MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: " s " } as unknown as NodeJS.ProcessEnv).config).toEqual({ tenantId: "t", clientId: "c", clientSecret: "s" });
  });
});

describe("redirectAddress", () => {
  it("is ignored on production", () => {
    expect(redirectAddress({ VERCEL_ENV: "production", EMAIL_REDIRECT_TO: "me@x.ng" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(redirectAddress({ VERCEL_ENV: "preview", EMAIL_REDIRECT_TO: " Me@x.ng " } as unknown as NodeJS.ProcessEnv)).toBe("me@x.ng");
    expect(redirectAddress({ EMAIL_REDIRECT_TO: "not an address" } as unknown as NodeJS.ProcessEnv)).toBeNull();
  });
});

describe("secretExpiry", () => {
  const today = "2026-12-02";
  it("is unknown or invalid without a good date", () => {
    expect(secretExpiry(undefined, today)).toEqual({ state: "unknown" });
    expect(secretExpiry("2027-13-01", today)).toEqual({ state: "invalid", value: "2027-13-01" });
  });
  it("warns within 30 days and fails once past", () => {
    expect(secretExpiry("2027-01-01", today)).toEqual({ state: "soon", on: "2027-01-01", days: 30 });
    expect(secretExpiry("2027-01-02", today)).toEqual({ state: "ok", on: "2027-01-02", days: 31 });
    expect(secretExpiry("2026-12-02", today)).toEqual({ state: "soon", on: "2026-12-02", days: 0 });
    expect(secretExpiry("2026-12-01", today)).toEqual({ state: "expired", on: "2026-12-01", days: -1 });
  });
});
