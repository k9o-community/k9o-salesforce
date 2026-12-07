/**
 * salesforce: Console UI, served as an iframe from the extension's static bundle (`iframe/console/index.html`).
 *
 * One read-only page, chosen from the `route` the Console sends in its host context (the tail after /extensions/<slug>/):
 *   orgs/:org_id/state       -> ConnectionAndSync (Architect + Scout)
 * Connecting, reconnecting and disconnecting Salesforce (the OAuth flow) belong to the Console, not to this page.
 *
 * The look is the Console's (src/ui: tokens, Button, Pill, Panel, Stat, EmptyState). Calls to this extension's API go
 * through the Console (`host.api`), which makes them as the operator; the iframe holds no token.
 */

import { useCallback, useEffect, useState, type FC, type ReactNode } from "react";
import { ApiError, type Host } from "./ui/host.ts";
import { Button, EmptyState, Loading, Notice, PageHeader, Panel, Pill, Stat } from "./ui/kit.tsx";

export type ConsoleRouteProps = {
  host: Host;
  params: Record<string, string>;
};

type ConsoleRouteMap = Record<string, FC<ConsoleRouteProps>>;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------------------
// Connection and sync
// ---------------------------------------------------------------------------

type ChannelState = { channel: string; lag_events: number; last_event_at?: number; last_sync_failed: boolean };

type SyncStateData = {
  salesforce_org_id: string;
  environment: "production" | "sandbox";
  installed_at?: number;
  last_event_at?: number;
  event_count: number;
  account_count: number;
  contact_count: number;
  opportunity_count: number;
  lead_count: number;
  lag_events: number;
  last_sync_failed: boolean;
  channels: ChannelState[];
};

type DashboardState =
  | { status: "loading" }
  | { status: "loaded"; data: SyncStateData }
  | { status: "empty" }
  | { status: "error"; message: string };

export function _fmtEpoch(ts?: number): string {
  if (!ts) return "—";
  return new Date(ts * 1000).toLocaleString();
}

/** True when no org id is selected: the page must make no API call and show the empty state. */
export function _needsSelection(id: string | undefined): boolean {
  return !id || id.trim() === "";
}

/** "/data/AccountChangeEvent" -> "Account". */
export function _channelShortName(channel: string): string {
  return channel.replace("/data/", "").replace("ChangeEvent", "");
}

/** A 404 means the org has no sync row yet: an empty state, not an error. Any other failure stays an error. */
export function _stateForLoadError(e: unknown): DashboardState {
  if (e instanceof ApiError && e.status === 404) return { status: "empty" };
  return { status: "error", message: errorText(e) };
}

const num = (n: number): string => n.toLocaleString();

const ConnectionAndSync: FC<ConsoleRouteProps> = ({ host, params }) => {
  const orgId = params["org_id"] ?? "";
  const [dash, setDash] = useState<DashboardState>({ status: "loading" });

  const load = useCallback(async () => {
    if (_needsSelection(orgId)) return;
    setDash({ status: "loading" });
    try {
      const r = await host.api<SyncStateData>("GET", `/sync/status?salesforce_org_id=${encodeURIComponent(orgId)}`);
      setDash({ status: "loaded", data: r.data });
    } catch (e) {
      setDash(_stateForLoadError(e));
    }
  }, [host, orgId]);

  useEffect(() => {
    void load();
  }, [load]);

  return <SyncView dash={dash} orgId={orgId} onRefresh={load} />;
};

/** The page for one load state (presentational: the component above owns the state and the call). */
export function _renderForState(dash: DashboardState, orgId: string, onRefresh: () => void = () => {}): ReactNode {
  return <SyncView dash={dash} orgId={orgId} onRefresh={onRefresh} />;
}

function SyncView({ dash, orgId, onRefresh }: { dash: DashboardState; orgId: string; onRefresh: () => void }) {
  const d = dash.status === "loaded" ? dash.data : null;
  const tile = (label: string, v: number): ReactNode => <Stat key={label} label={label} value={num(v)} />;

  if (_needsSelection(orgId)) {
    return (
      <main className="k9o-page">
        <PageHeader title="Salesforce connection and sync" />
        <EmptyState title="No org selected" description="Open one from the Console to see its connection and sync state." />
      </main>
    );
  }

  return (
    <main className="k9o-page">
      <PageHeader
        title="Salesforce connection and sync"
        sub={<>Org <code>{orgId}</code></>}
        actions={<Button variant="secondary" loading={dash.status === "loading"} onClick={onRefresh}>Refresh</Button>}
      />

      {dash.status === "error" && (
        <Notice variant="danger" title="Couldn't load the sync state">{dash.message}</Notice>
      )}
      {dash.status === "loading" && <Loading>Loading sync state…</Loading>}
      {dash.status === "empty" && (
        <EmptyState title="No sync recorded yet" description="This org has not synced yet." />
      )}

      {d && (
        <>
          <div className="k9o-row">
            <Pill variant={d.environment === "sandbox" ? "default" : "primary"}>{d.environment === "sandbox" ? "Sandbox" : "Production"}</Pill>
            {d.lag_events > 0 && <Pill variant={d.lag_events > 100 ? "danger" : "warning"}>{num(d.lag_events)} events behind</Pill>}
            {d.last_sync_failed && <Pill variant="danger">Last sync failed</Pill>}
          </div>

          {d.last_sync_failed && (
            <Notice variant="warning" title="The last sync did not complete">
              Salesforce did not accept the most recent request. The sync retries on its own; if this stays, check the connection in the Console.
            </Notice>
          )}

          <div className="k9o-stats">
            {tile("Accounts", d.account_count)}
            {tile("Contacts", d.contact_count)}
            {tile("Opportunities", d.opportunity_count)}
            {tile("Leads", d.lead_count)}
            {tile("Events received", d.event_count)}
          </div>

          <div className="k9o-stats">
            <Stat text label="Salesforce org" value={<code>{d.salesforce_org_id}</code>} />
            <Stat text label="Connected" value={_fmtEpoch(d.installed_at)} />
            <Stat text label="Last event" value={_fmtEpoch(d.last_event_at)} />
          </div>

          <Panel title="Change channels" description="Record changes received from Salesforce, by channel." flush>
            {d.channels.length === 0 ? (
              <EmptyState title="No channels yet" description="Channels appear here after the first change event." />
            ) : (
              <table className="k9o-table">
                <thead>
                  <tr>
                    <th scope="col">Channel</th>
                    <th scope="col" className="k9o-num">Events behind</th>
                    <th scope="col">Last event</th>
                    <th scope="col">State</th>
                  </tr>
                </thead>
                <tbody>
                  {d.channels.map((c) => (
                    <tr key={c.channel}>
                      <td className="k9o-primary">{_channelShortName(c.channel)}</td>
                      <td className="k9o-num">{num(c.lag_events)}</td>
                      <td className="k9o-meta">{_fmtEpoch(c.last_event_at)}</td>
                      <td>
                        <Pill variant={c.last_sync_failed ? "danger" : "success"}>{c.last_sync_failed ? "Error" : "Healthy"}</Pill>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        </>
      )}
    </main>
  );
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const CONSOLE_ROUTES_MAP: ConsoleRouteMap = {
  "/extensions-admin/salesforce/orgs/:org_id/state": ConnectionAndSync,
};

export type ResolvedRoute = { view: "state"; params: Record<string, string> };

const STATE_ROUTE = /^orgs\/([^/]+)\/state$/;

/**
 * Picks the view from the host's route string (leading and trailing slashes ignored). The only page this iframe serves
 * is connection and sync; an empty or unknown route shows it too (with no org id), because the Console owns the install flow.
 */
export function resolveRoute(route: string | undefined): ResolvedRoute {
  const clean = (route ?? "").replace(/^\/+|\/+$/g, "");
  const m = STATE_ROUTE.exec(clean);
  if (m) {
    try {
      return { view: "state", params: { org_id: decodeURIComponent(m[1] ?? "") } };
    } catch {
      /* malformed escape: fall through to the default */
    }
  }
  return { view: "state", params: {} };
}

export { ConnectionAndSync };
export type { SyncStateData, ChannelState };
