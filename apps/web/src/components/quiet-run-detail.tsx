"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, browserApi } from "@/lib/api";
import type { CompanyOverview, RunDetail, Task } from "@/lib/types";
import { statusLabel } from "@/lib/i18n";
import { recordedUsd } from "@/lib/decision-semantics";
import { workCopy } from "@/lib/work-copy";
import { cancellable, lastRecordedAt, runCostValue, runCostCompatibility } from "@/lib/work-loop";
import { useLiveEvents } from "@/lib/use-events";
import { useBarHeight } from "@/lib/use-bar-height";
import { useLocale } from "./locale-provider";
import { StatusPill } from "./ui";
import { QuietRunRecord } from "./quiet-run-record";
import { Icon } from "./icons";
import { runTitle } from "@/lib/run-title";

export function QuietRunDetail({ companyId, initial, task: initialTask = null, overview: initialOverview, observedAt, back }: { companyId: string; initial: RunDetail; task?: Task | null; overview: CompanyOverview | null; observedAt: number; back: string }) {
  const locale = useLocale();
  const c = workCopy(locale);
  const [detail, setDetail] = useState(initial);
  const [overview, setOverview] = useState(initialOverview);
  const [task, setTask] = useState(initialTask);
  const [taskFailed, setTaskFailed] = useState(!!initial.run.taskId && !initialTask);
  const [snapshotAt, setSnapshotAt] = useState(observedAt);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [contextFailed, setContextFailed] = useState(!initialOverview);
  const [lostAccess, setLostAccess] = useState(false);
  const [cancelState, setCancelState] = useState<"idle" | "requested" | "uncertain">("idle");
  const [cancelFocus, setCancelFocus] = useState(0);
  const outcome = useRef<HTMLParagraphElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const lock = useRef(false);
  const readSeq = useRef(0);
  const mounted = useRef(true);
  const actions = useRef<HTMLElement>(null);
  const { events, connected } = useLiveEvents(companyId, { max: 50 });
  const path = `/companies/${companyId}/runs/${initial.run.id}`;
  const { run } = detail;
  const active = cancellable(run.status);
  const canChange = !!overview && overview.role !== "viewer" && !lostAccess;
  const persistent = active && canChange;
  useBarHeight(actions, "--quiet-action-height", persistent);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; readSeq.current++; }; }, []);
  // Only a user-confirmed cancellation moves focus, never live updates or polling.
  useEffect(() => { if (cancelFocus) (outcome.current ?? heading.current)?.focus(); }, [cancelFocus]);

  /** Read-only retries never replay a tool or a cancel signal. Sequence guards reject older snapshots. */
  const refresh = useCallback(async () => {
    const seq = ++readSeq.current;
    const [next, company, linked] = await Promise.allSettled([
      browserApi.get<RunDetail>(`${path}?view=quiet`), browserApi.get<CompanyOverview>(`/companies/${companyId}`),
      initial.run.taskId ? browserApi.get<{ task: Task | null }>(`/companies/${companyId}/tasks/${initial.run.taskId}`) : Promise.resolve({ task: null }),
    ]);
    if (!mounted.current || seq !== readSeq.current) return null;
    // Losing authority hides the snapshot. A transient context outage must not
    // freeze successful run reads, but it must disable permissioned actions.
    if ([next, company].some((result) => result.status === "rejected" && result.reason instanceof ApiError && [401, 403, 404].includes(result.reason.status))) {
      setLostAccess(true); setOverview(null); return null;
    }
    if (next.status === "fulfilled") { setDetail(next.value); setSnapshotAt(Date.now()); }
    setOverview(company.status === "fulfilled" ? company.value : null);
    setTask(linked.status === "fulfilled" ? linked.value.task : null); setTaskFailed(linked.status === "rejected");
    setFailed(next.status === "rejected"); setContextFailed(company.status === "rejected");
    return next.status === "fulfilled" && company.status === "fulfilled" ? { detail: next.value, overview: company.value } : null;
  }, [companyId, path, initial.run.taskId]);

  const matchedSeq = events.reduce((max, event) => event.correlation.runId === initial.run.id ? Math.max(max, event.seq) : max, 0);
  useEffect(() => { if (matchedSeq || connected) void refresh(); }, [matchedSeq, connected, refresh]);
  useEffect(() => {
    if (!active || lostAccess) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible" && !lock.current) void refresh(); }, 10000);
    const visible = () => { if (document.visibilityState === "visible" && !lock.current) void refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [active, cancelState, lostAccess, refresh]);

  async function cancel() {
    if (lock.current || !canChange || !active || failed || cancelState !== "idle") return;
    if (!window.confirm(c.cancelConfirm)) return;
    lock.current = true; setBusy(true);
    try {
      const fresh = await refresh();
      if (!fresh || fresh.overview.role === "viewer" || !cancellable(fresh.detail.run.status)) return;
      // Stop background reads overwriting a response while the mutation is in flight.
      readSeq.current++;
      setCancelState("uncertain");
      await browserApi.post<{ ok: boolean; signalled: boolean; status: string }>(`${path}/cancel`, { reason: c.cancelReason });
      setCancelState("requested");
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && [401, 403, 404].includes(e.status)) { setLostAccess(true); setOverview(null); }
      else { setCancelState("uncertain"); setFailed(true); }
    } finally { lock.current = false; if (mounted.current) { setBusy(false); setCancelFocus((value) => value + 1); } }
  }

  if (lostAccess) return <div className="q-decision-page"><h1 ref={heading} tabIndex={-1}>{c.runs}</h1><p role="alert" className="q-notice">{c.lostAccess}</p><Link className="q-link" href={`/app/c/${companyId}/runs`}>{c.back}</Link></div>;
  const agent = overview?.agents.find((a) => a.id === run.agentId);
  const timeZone = (() => { try { return new Intl.DateTimeFormat(locale, { timeZone: overview?.company.timezone || "UTC" }).resolvedOptions().timeZone; } catch { return "UTC"; } })();
  const date = (value: string) => new Date(value).toLocaleString(locale, { timeZone, timeZoneName: "short" });
  const cost = recordedUsd(runCostValue(run), locale) ?? c.unavailable;
  const budget = recordedUsd(agent?.budgetUsdPerRun, locale) ?? c.unavailable;
  const latest = lastRecordedAt(detail);
  const current = [...detail.steps].reverse().find((step) => !step.finishedAt);
  const [firstLine = "", ...contextLines] = run.intent.split(/\r?\n/);
  const shortTitle = runTitle(firstLine);
  const title = shortTitle || c.runDetails;
  // A shortened heading keeps the whole instruction readable below it.
  const instructions = (shortTitle && shortTitle !== firstLine.trim() ? run.intent : contextLines.join("\n")).trim();
  const goal = task?.goalId ? overview?.goals?.find((item) => item.id === task.goalId)?.title ?? c.unavailable : task ? c.noGoal : c.unavailable;
  const cancellation = run.status === "cancelled" ? c.cancelConfirmed : cancelState !== "idle" && !active ? `${statusLabel(locale, run.status)}. ${c.partial}` : cancelState === "requested" ? c.cancelRequested : cancelState === "uncertain" ? c.cancelUnknown : null;
  const time = (value: string | null) => value ? <time dateTime={value}>{date(value)}</time> : c.unavailable;
  return <div className="q-decision-page q-run-page">
    <Link className="q-link q-run-back" href={back}>{c.back}</Link>
    <header className="q-page-heading"><div><h1 ref={heading} tabIndex={-1}>{title}</h1><div className="q-run-heading-meta"><StatusPill status={run.status} label={statusLabel(locale, run.status)} /><span>{agent?.name ?? c.unavailable}</span><span>{c.started}: {time(run.startedAt)}</span></div>{instructions && <p className="q-prose q-run-context"><span>{c.instructions}</span>{instructions}</p>}</div></header>
    {cancellation && <p ref={outcome} tabIndex={-1} role="status" className="q-notice">{cancellation}</p>}
    {failed && <p role="alert" className="q-notice">{c.refreshFailed}</p>}
    {runCostCompatibility(run, locale) && <p className="q-notice" role="status">{runCostCompatibility(run, locale)}</p>}
    {contextFailed && <p role="alert" className="q-notice">{c.noAuthority}</p>}
    {taskFailed && <p role="alert" className="q-notice">{c.taskUnavailable}</p>}
    {!connected && active && <p className="q-notice">{c.stale}</p>}
    {active && snapshotAt - Date.parse(latest) > 5 * 60_000 && <p className="q-notice">{c.staleTrace}</p>}
    <div className="q-row q-snapshot"><span>{c.observed}: {time(new Date(snapshotAt).toISOString())}</span><button className="btn" disabled={busy} onClick={() => void refresh()}>{cancelState !== "idle" && active ? c.cancelCheck : c.refresh}</button></div>
    <div className="q-detail-grid"><QuietRunRecord detail={detail} companyId={companyId} locale={locale} observedAt={snapshotAt} timeZone={timeZone} />
      <aside className="q-detail-aside q-run-aside"><section><h2>{c.runDetails}</h2><dl className="q-facts"><div><dt>{c.task}</dt><dd>{task?.title ?? (run.taskId ? c.unavailable : c.noTask)}</dd></div><div><dt>{c.goal}</dt><dd>{goal}</dd></div><div><dt>{c.owner}</dt><dd>{agent?.name ?? c.unavailable}{agent && ` · ${agent.kind}`}</dd></div><div><dt>{c.createdAt}</dt><dd>{time(run.createdAt)}</dd></div><div><dt>{c.recorded}</dt><dd>{time(latest)}</dd></div><div><dt>{c.timezone}</dt><dd>{timeZone}</dd></div><div><dt>{c.current}</dt><dd>{current?.title ?? c.unavailable}</dd></div><div><dt>{c.next}</dt><dd>{c.nextHint}</dd></div><div><dt>{c.runCost}</dt><dd className="q-run-cost">{cost}</dd></div></dl><p>{c.runCostHint}</p></section>
        <section><h2>{c.authority}</h2>{overview ? <><dl className="q-facts"><div><dt>{c.autonomy}</dt><dd>L{overview.company.autonomyLevel} · {overview.role}</dd></div><div><dt>{c.budget}</dt><dd>{budget}</dd></div></dl><p>{c.budgetHint}</p><details><summary>{c.allowlist}</summary><ul className="q-tool-list">{agent?.toolAllowlist.length ? agent.toolAllowlist.map((tool) => <li key={tool}>{tool}</li>) : <li>{c.noTools}</li>}</ul></details><Link className="q-link" href={`/app/c/${companyId}/settings`}>{c.settings}</Link></> : <p>{c.noAuthority}</p>}</section>
        <section><h2>{c.cancel}</h2><p>{c.cancelHint}</p>{overview?.role === "viewer" && <p>{c.readOnly}</p>}</section>
      </aside></div>
    {persistent && <footer className="q-actions q-run-actions" data-persistent="true" ref={actions} aria-label={c.cancel}><div><p>{c.runCost}: <strong>{cost}</strong> · {c.budget}: {budget}</p></div><button className="btn btn-danger" disabled={busy || failed || cancelState !== "idle"} onClick={cancel}><Icon.X size={16} />{busy ? c.cancelling : cancelState === "idle" ? c.cancel : c.cancelPending}</button></footer>}
  </div>;
}
