import { describe, expect, test } from "bun:test";
import { isVendorAuthorizeUrl } from "../src/oauth-redirect.ts";

describe("isVendorAuthorizeUrl (Salesforce)", () => {
  test("production accepts login.salesforce.com, sandbox accepts test.salesforce.com, and neither accepts the other", () => {
    expect(isVendorAuthorizeUrl("https://login.salesforce.com/services/oauth2/authorize?state=x", "production")).toBe(true);
    expect(isVendorAuthorizeUrl("https://test.salesforce.com/services/oauth2/authorize?state=x", "sandbox")).toBe(true);
    expect(isVendorAuthorizeUrl("https://test.salesforce.com/services/oauth2/authorize", "production")).toBe(false);
    expect(isVendorAuthorizeUrl("https://login.salesforce.com/services/oauth2/authorize", "sandbox")).toBe(false);
  });
  test("refuses http, userinfo, a port, a subdomain anyone could own, lookalike hosts, other schemes and non-strings", () => {
    for (const bad of [
      "http://login.salesforce.com/a",
      "https://u:p@login.salesforce.com/a",
      "https://login.salesforce.com:8443/a",
      "https://evil.my.salesforce.com/a",
      "https://login.force.com/a",
      "https://evillogin.salesforce.com/a",
      "https://login.salesforce.com.evil.example/a",
      "javascript:alert(1)",
      "/relative",
      "",
    ]) expect(isVendorAuthorizeUrl(bad, "production")).toBe(false);
    for (const bad of [undefined, null, 5, {}]) expect(isVendorAuthorizeUrl(bad, "production")).toBe(false);
  });
});
