"use client";

import { QuietSelect } from "./quiet-select";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ApiError, browserApi } from "@/lib/api";
import type { CompanionDevice, ProviderCredential, ProviderModel, ProviderType, UsageRow } from "@/lib/types";
import { providerCheckMessage, type ProviderCheckResult } from "@/lib/provider-check";
import { Card, Empty, StatusPill, Ago, usd } from "./ui";

export function ProvidersPanel({ orgId, types, providers, models, usage, devices, isAdmin, quiet = false, modelsAvailable = true, usageAvailable = true, devicesAvailable = true }: { orgId: string; types: ProviderType[]; providers: ProviderCredential[]; models: ProviderModel[]; usage: UsageRow[]; devices: CompanionDevice[]; isAdmin: boolean; quiet?: boolean; modelsAvailable?: boolean; usageAvailable?: boolean; devicesAvailable?: boolean }) {
  const router = useRouter();
  const [type, setType] = useState(types[0]?.type ?? "openai");
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const info = types.find((t) => t.type === type);
  const base = `/orgs/${orgId}`;

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    setError(null);
    setBusy("add");
    try {
      const secretConfigRaw = String(fd.get("secretConfig") ?? "").trim();
      const configRaw = String(fd.get("config") ?? "").trim();
      const baseUrl = String(fd.get("baseUrl") ?? "").trim();
      const deviceId = String(fd.get("deviceId") ?? "").trim();
      const config = configRaw ? (JSON.parse(configRaw) as Record<string, unknown>) : {};
      if (deviceId) config.deviceId = deviceId;
      const { provider } = await browserApi.post<{ provider: ProviderCredential }>(`${base}/providers`, {
        providerType: type,
        label: String(fd.get("label") ?? "").trim() || undefined,
        secret: String(fd.get("secret") ?? "").trim() || undefined,
        secretConfig: secretConfigRaw ? (JSON.parse(secretConfigRaw) as Record<string, unknown>) : undefined,
        config: Object.keys(config).length ? config : undefined,
        baseUrl: baseUrl || undefined,
        priority: Number(fd.get("priority") || 100),
      });
      form.reset();
      await test(provider.id);
      router.refresh();
    } catch (err) {
      setError(err instanceof SyntaxError ? "Config must be valid JSON" : !quiet && err instanceof ApiError ? err.message : "Failed to add provider. Check the configuration and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function test(id: string) {
    setBusy(id);
    try {
      const r = await browserApi.post<ProviderCheckResult>(`${base}/providers/${id}/test`, {});
      setTestResult((m) => ({ ...m, [id]: quiet && !r.ok ? "Connection check did not pass. Check the provider configuration and permissions." : providerCheckMessage(r) }));
      router.refresh();
    } catch (err) {
      setTestResult((m) => ({ ...m, [id]: !quiet && err instanceof ApiError ? err.message : "Connection check failed. Try again." }));
    } finally {
      setBusy(null);
    }
  }

  async function toggle(p: ProviderCredential) {
    await browserApi.patch(`${base}/providers/${p.id}`, { enabled: !p.enabled }).catch((err: unknown) => setError(!quiet && err instanceof ApiError ? err.message : "Update failed. Reload to check the current status."));
    router.refresh();
  }
  async function remove(p: ProviderCredential) {
    if (!confirm(`Delete ${p.label}? Runs that depend on it will fail over to other credentials.`)) return;
    await browserApi.del(`${base}/providers/${p.id}`).catch((err: unknown) => setError(!quiet && err instanceof ApiError ? err.message : "Delete failed. Reload to check the current status."));
    router.refresh();
  }

  const totalCost = usage.reduce((s, u) => s + u.costUsd, 0);
  const totalCalls = usage.reduce((s, u) => s + u.calls, 0);
  const simulatedProviders = new Set(models.filter(({ model }) => model.simulated).map(({ credentialId }) => credentialId));

  return (
    <div className="space-y-5">
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}

      <Card title="Configured providers" className="nb-left-green">
        {providers.length === 0 ? <Empty>No AI providers yet. Add at least one below — agents cannot run without a model.</Empty> : (
          <ul className="divide-y divide-line text-sm">
            {providers.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-provider-id={p.id}>
                <div className="min-w-0">
                  <div className={quiet ? "quiet-provider-badges flex flex-wrap items-center gap-2" : "flex items-center gap-2"}><span className="font-medium">{p.label}</span><span className="pill text-muted">{p.providerType}</span><StatusPill status={p.status} />{!p.enabled && <span className="pill text-warn">disabled</span>}{p.companyId && <span className="pill text-muted">company-scoped</span>}</div>
                  {quiet && modelsAvailable && simulatedProviders.has(p.id) && <div className="text-xs text-muted">Simulated · no real charges</div>}
                  <div className="text-xs text-muted">
                    {quiet ? p.secretLast4 ? "Credential stored" : p.authMethod : p.secretLast4 ? `•••• ${p.secretLast4}` : p.authMethod} · {p.baseUrl ?? "default endpoint"} · priority {p.priority} · {p.status === "catalog_only" ? "API key and generation unverified" : p.lastVerifiedAt || !quiet ? <>connection checked <Ago iso={p.lastVerifiedAt} /></> : "Connection check: Not available"}
                    {p.lastError && <span className="text-danger"> · {quiet ? "Connection check failed. Check configuration and test again." : p.lastError}</span>}
                  </div>
                  {testResult[p.id] !== undefined && <div role="status" className={`text-xs ${testResult[p.id]?.startsWith("OK") ? "text-ok" : testResult[p.id]?.startsWith("Catalog") ? "text-warn" : "text-danger"}`}>{testResult[p.id]}</div>}
                </div>
                <div className={quiet ? "quiet-provider-actions" : "flex gap-1"}>
                  <button className="btn" disabled={busy === p.id || !isAdmin} onClick={() => test(p.id)}>{busy === p.id ? "Testing…" : "Test"}</button>
                  <button className="btn" disabled={!isAdmin} onClick={() => toggle(p)}>{p.enabled ? "Disable" : "Enable"}</button>
                  <button className="btn btn-danger" disabled={!isAdmin} onClick={() => remove(p)}>Delete</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {(!quiet || types.length > 0) && <form onSubmit={add} className="card nb-left-purple space-y-3">
        <h2 className="font-semibold">Add a provider</h2>
        <p className="text-sm text-muted">Bring your own key. Secrets are encrypted at rest with the server&rsquo;s master key and never returned to the browser. Local servers (Ollama, LM Studio, vLLM) need no key.</p>
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <label className="block"><span className="label">Provider</span>
            <QuietSelect className="input" value={type} onChange={(e) => setType(e.target.value)} name="type">
              {types.map((t) => <option key={t.type} value={t.type}>{t.displayName}{t.local ? " (local)" : ""}</option>)}
            </QuietSelect></label>
            {info?.docsUrl && <a className="mt-1 block text-xs text-accent hover:underline" href={info.docsUrl} target="_blank" rel="noreferrer">Provider docs ↗</a>}
            {info?.subscriptionNote && <p className="mt-1 text-xs text-warn">{info.subscriptionNote}</p>}
          </div>
          <div><label className="block"><span className="label">Label</span><input name="label" className="input" placeholder={info?.displayName ?? "My provider"} /></label></div>
          {info?.authMethod === "api_key" || info?.authMethod === "azure_api_key" ? (
            <div className="md:col-span-2"><label className="block"><span className="label">API key</span><input name="secret" type="password" autoComplete="off" className="input mono" required /></label></div>
          ) : info?.authMethod === "aws_sigv4" ? (
            <div className="md:col-span-2"><label className="block"><span className="label">AWS credentials (JSON)</span>{quiet ? <input name="secretConfig" type="password" autoComplete="off" className="input mono" required /> : <textarea name="secretConfig" className="input mono" placeholder='{"accessKeyId":"…","secretAccessKey":"…","region":"us-east-1"}' required />}</label></div>
          ) : info?.authMethod === "gcp_service_account" ? (
            <div className="md:col-span-2"><label className="block"><span className="label">Service-account JSON</span>{quiet ? <input name="secretConfig" type="password" autoComplete="off" className="input mono" required /> : <textarea name="secretConfig" className="input mono min-h-32" placeholder='{"type":"service_account", …}' required />}</label></div>
          ) : info?.authMethod === "companion" ? (
            <div className="md:col-span-2">
              <label className="label">Paired companion</label>
              {!devicesAvailable ? <p className="text-sm text-warn">Companions are not available. Reload before adding this provider.</p> : devices.length === 0 ? (
                <p className="text-sm text-warn">No paired companion yet. Pair one in the Local Companions section below first; no secret is stored on the server.</p>
              ) : (
                <QuietSelect name="deviceId" className="input" required>
                  {devices.map((d) => <option key={d.id} value={d.id}>{d.name}{d.online ? " (online)" : " (offline)"}</option>)}
                </QuietSelect>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted md:col-span-2">No credential needed. Make sure the server can reach the base URL below.</p>
          )}
          <div><label className="block"><span className="label">Base URL {!quiet && info?.defaultBaseUrl && <span className="text-muted">(default {info.defaultBaseUrl})</span>}</span><input name="baseUrl" type="url" className="input mono" placeholder={info?.defaultBaseUrl ?? "https://"} required={!info?.defaultBaseUrl && info?.authMethod !== "companion"} /></label></div>
          <div><label className="block"><span className="label">Priority (lower is preferred)</span><input name="priority" type="number" min={0} max={1000} defaultValue={100} className="input" /></label></div>
          {info?.authMethod === "azure_api_key" && <div className="md:col-span-2"><label className="block"><span className="label">Extra config (JSON)</span><textarea name="config" className="input mono" placeholder='{"apiVersion":"2024-10-21","deployments":{"gpt-4o":"my-deployment"}}' /></label></div>}
        </div>
        <div className="flex justify-end"><button className="btn btn-primary" disabled={busy === "add" || !isAdmin || (quiet && info?.authMethod === "companion" && (!devicesAvailable || devices.length === 0))}>{busy === "add" ? "Adding & testing…" : "Add and test"}</button></div>
      </form>}

      <Card title={quiet ? modelsAvailable && models.length > 0 ? `Discovered models (${models.length})` : "Model discovery" : modelsAvailable ? `Available models (${models.length})` : "Available models · Not available"} className="nb-left-blue">
        <p className="mb-3 text-xs text-muted">Catalog entries and capability estimates are discovery data. A completed agent run is required to verify generation and tool use.</p>
        {!modelsAvailable ? <p className="text-muted">Model discovery could not be read. Reload to try again.</p> : models.length === 0 ? <Empty>No models discovered yet. Add a provider and run Test.</Empty> : (
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-panel text-left text-muted"><tr><th className="py-1">Model</th><th>Provider</th><th>Tier</th><th>Capabilities</th><th>Price in/out per 1M</th><th></th></tr></thead>
              <tbody>
                {models.map((m) => (
                  <tr key={`${m.credentialId}-${m.model.id}`} className="border-t border-line">
                    <td className="mono py-1">{m.model.id}</td><td>{m.provider}</td><td>{m.model.tier}</td>
                    <td>{Object.entries(m.model.capabilities).filter(([, v]) => v === true).map(([k]) => k).join(", ")}</td>
                    <td>{m.model.pricing ? `${usd(m.model.pricing.inputPerMTok)} / ${usd(m.model.pricing.outputPerMTok)}` : m.model.local ? "local" : quiet ? "Not available" : "—"}</td>
                    <td>{!m.healthy && <span className="text-warn">unhealthy</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title={quiet && (!usageAvailable || usage.length === 0) ? "Usage · last 30 days · Cost: Not available" : `Usage · last 30 days · ${usd(totalCost)} · ${totalCalls} calls`} className="nb-left-orange">
        {!usageAvailable ? <p className="text-muted">Usage could not be read. No spend is inferred from missing data.</p> : usage.length === 0 ? <Empty>No AI calls recorded yet.</Empty> : (
          <div className={quiet ? "quiet-tools-table" : undefined}><table className="w-full text-sm">
            <thead className="text-left text-xs text-muted"><tr><th className="py-1">Provider</th><th>Model</th><th>Calls</th><th>Errors</th><th>Tokens in / out</th><th>Cost</th></tr></thead>
            <tbody>
              {usage.map((u) => (
                <tr key={`${u.provider}-${u.model}`} className="border-t border-line"><td className="py-1">{u.provider}</td><td className="mono">{u.model}</td><td>{u.calls}</td><td className={u.errors ? "text-danger" : ""}>{u.errors}</td><td>{u.inputTokens.toLocaleString()} / {u.outputTokens.toLocaleString()}</td><td>{usd(u.costUsd)}</td></tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Card>
    </div>
  );
}
