/**
 * The console sends the browser where the server's OAuth start response says. A response is data: this refuses anything that is not
 * `https://login.salesforce.com` (production) or `https://test.salesforce.com` (sandbox) with no userinfo and no port (anyone can own a subdomain of salesforce.com or force.com, so a suffix match is not enough).
 */
export type SalesforceEnvironment = "production" | "sandbox";

export function isVendorAuthorizeUrl(raw: unknown, environment: SalesforceEnvironment): raw is string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 4096) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.port !== "") return false;
  return u.hostname.toLowerCase() === (environment === "production" ? "login.salesforce.com" : "test.salesforce.com");
}
