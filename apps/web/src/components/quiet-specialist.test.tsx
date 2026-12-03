import { createElement } from "react";
import { existsSync } from "node:fs";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { specialistPage, SpecialistLoading } from "./quiet-specialist";
import { QuietSpecialistProvider } from "./quiet-specialist-context";
import { ProjectWorkspace } from "./project-workspace";
import { FinanceCenter } from "./finance-center";
import { GrowthPipeline } from "./growth-pipeline";
import { QuietWorkNavigation } from "./quiet-work-navigation";
import { WORKSPACE_ROUTES } from "@/lib/workspace-navigation";
import WorkspaceLoading from "@/app/app/loading";
import type { GrowthSnapshot } from "@/lib/types";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server", () => ({ getLocale: async () => "en" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), notFound: () => { throw new Error("NEXT_HTTP_ERROR_FALLBACK;404"); } }));
afterEach(() => vi.unstubAllEnvs());
const html = (element: React.ReactNode) => renderToStaticMarkup(element);
const streamed = async (element: React.ReactNode) => {
  const errors: unknown[] = [];
  const stream = await renderToReadableStream(element, { onError: (error) => { errors.push(error); } });
  await stream.allReady;
  if (errors.length) throw errors[0];
  return new Response(stream).text();
};

describe("specialist rollout boundary", () => {
  it.each([undefined, "legacy", "unknown"])("keeps the incumbent unchanged for %s", async (value) => {
    vi.stubEnv("STEWARD_WORKSPACE_SHELL", value);
    vi.stubEnv("VERCEL_ENV", value === undefined ? undefined : "production");
    const original = createElement("p", null, "Existing company view");
    expect(await specialistPage("projects", async () => original)).toBe(original);
    expect(html(await SpecialistLoading())).toBe(html(createElement(WorkspaceLoading)));
    await expect(specialistPage("projects", async () => { throw new ApiError(403, "forbidden", "old error"); })).rejects.toThrow("old error");
  });
  // A segment fallback changes shell-off transitions even if it renders PageSkeleton or null.
  it.each(["projects", "chat", "activity", "workflows", "signals", "growth", "finance", "site"])("does not install a legacy-changing segment boundary at %s", (surface) => {
    expect(existsSync(new URL(`../app/app/c/[companyId]/${surface}/loading.tsx`, import.meta.url))).toBe(false);
  });
  it("only wraps the real result when Quiet is selected", async () => {
    vi.stubEnv("STEWARD_WORKSPACE_SHELL", "quiet");
    const render = vi.fn(async () => createElement("p", null, "Actual API output"));
    expect(await streamed(await specialistPage("growth", render))).toContain('data-surface="growth"');
    expect(render).toHaveBeenCalledTimes(1);
    expect(html(await SpecialistLoading())).toContain('aria-busy="true"');
  });
  it("streams the inline Quiet fallback before the real scoped result resolves", async () => {
    vi.stubEnv("STEWARD_WORKSPACE_SHELL", "quiet");
    let complete!: (result: React.ReactNode) => void;
    const pending = new Promise<React.ReactNode>((resolve) => { complete = resolve; });
    const render = vi.fn(() => pending);
    const stream = await renderToReadableStream(createElement("main", null, await specialistPage("projects", render)));
    const reader = stream.getReader();
    const first = await reader.read();
    complete(createElement("p", null, "Actual scoped projects"));
    const decoder = new TextDecoder();
    const fallback = decoder.decode(first.value);
    expect(fallback).toContain('aria-busy="true"');
    expect(fallback).not.toContain("Actual scoped projects");
    let remaining = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) remaining += decoder.decode(chunk.value);
    expect(remaining).toContain("Actual scoped projects");
    expect(render).toHaveBeenCalledTimes(1);
  });
  it.each([403, 503])("shows safe %s recovery instead of an empty dataset or API body", async (status) => {
    vi.stubEnv("STEWARD_WORKSPACE_SHELL", "quiet");
    const result = await streamed(await specialistPage("finance", async () => { throw new ApiError(status, "private", "sensitive upstream body"); }));
    expect(result).toContain(status === 403 ? "Access is limited" : "This view is unavailable");
    expect(result).not.toContain("sensitive upstream body");
    expect(result.includes("Try again")).toBe(status !== 403);
  });
  it("preserves not-found boundaries and unexpected failures", async () => {
    vi.stubEnv("STEWARD_WORKSPACE_SHELL", "quiet");
    await expect(streamed(await specialistPage("project", async () => { throw new ApiError(404, "missing", "foreign company"); }))).rejects.toThrow("404");
    await expect(streamed(await specialistPage("project", async () => { throw new Error("NEXT_REDIRECT"); }))).rejects.toThrow("NEXT_REDIRECT");
    expect(await streamed(await specialistPage("projects", async () => { throw new TypeError("fetch failed"); }))).toContain("Try again");
  });
});

describe("specialist presentation parity", () => {
  it("keeps the incumbent creation form open but discloses it in Quiet", () => {
    const project = createElement(ProjectWorkspace, { companyId: "real-company", initial: [] });
    expect(html(project)).not.toContain("<details");
    const quiet = html(createElement(QuietSpecialistProvider, { surface: "projects", children: project }));
    expect(quiet).toContain('<details class="q-specialist-create">');
    expect(quiet).toContain('name="objective"');
    expect(quiet).toContain("No active projects");
  });
  it("never invents finance zeros when no budgets or usage exist", () => {
    const props = { companyId: "real-company", budgets: [], ledger: [], aiUsage: [] };
    expect(html(createElement(FinanceCenter, props))).toContain("$0.0000");
    const quiet = html(createElement(FinanceCenter, { ...props, quiet: true }));
    expect(quiet.match(/Not available/g)).toHaveLength(4);
    expect(quiet).not.toContain("$0.0000");
  });
  it("discloses simulated and unverified portions without labeling real ledger charges", () => {
    const spendBreakdown = { realUsd: 4, simulatedUsd: 3, unverifiedUsd: 2 };
    const props = {
      companyId: "company",
      budgets: [{ category: "total" as const, period: "monthly", limitUsd: 100, spentUsd: 9, reservedUsd: 0, remainingUsd: 91, softThresholdPct: 80, hardStop: true, exhausted: false, overSoftThreshold: false, spendBreakdown }],
      ledger: [true, false, null].map((simulated, i) => ({
        id: String(i), category: "ai" as const, kind: "charge" as const, amountUsd: String([3, 4, 2][i]), simulated, refId: null, refType: "ai_call", periodKey: "2026-01", createdAt: "2026-01-01T00:00:00Z",
      })),
      aiUsage: [{ provider: "openai", model: "gpt-5", calls: 3, errors: 0, inputTokens: 1, outputTokens: 1, costUsd: 9, spendBreakdown }],
    };
    const quiet = html(createElement(FinanceCenter, { ...props, quiet: true }));
    expect(quiet.match(/\$3\.00.*?Simulated · no real charge/g)).toHaveLength(5);
    expect(quiet.match(/\$2\.00.*?Unverified/g)).toHaveLength(5);
    expect(quiet.match(/Non-simulated/g)).toHaveLength(4);
    const legacy = html(createElement(FinanceCenter, props));
    expect(legacy).not.toMatch(/Simulated|Unverified|Non-simulated/);
  });
  it.each([[3, 0], [0, 2], [0, 0]])("omits zero-valued breakdowns (simulated: %s, unverified: %s)", (simulatedUsd, unverifiedUsd) => {
    const spendBreakdown = { realUsd: 4, simulatedUsd, unverifiedUsd };
    const spentUsd = 4 + simulatedUsd + unverifiedUsd;
    const output = html(createElement(FinanceCenter, {
      companyId: "company",
      quiet: true,
      budgets: [{ category: "total", period: "monthly", limitUsd: 100, spentUsd, reservedUsd: 0, remainingUsd: 100 - spentUsd, softThresholdPct: 80, hardStop: true, exhausted: false, overSoftThreshold: false, spendBreakdown }],
      ledger: [],
      aiUsage: [{ provider: "openai", model: "gpt-5", calls: 3, errors: 0, inputTokens: 1, outputTokens: 1, costUsd: spentUsd, spendBreakdown }],
    }));
    const totalsAndBudgets = output.slice(0, output.indexOf("q-finance-model-row"));
    expect(totalsAndBudgets.match(/Simulated · no real charge/g) ?? []).toHaveLength(simulatedUsd === 0 ? 0 : 3);
    expect(output.match(/Unverified/g) ?? []).toHaveLength(unverifiedUsd === 0 ? 0 : 4);
  });
  it("labels a recorded simulated zero in a Quiet model row only", () => {
    const row = { provider: "ollama", calls: 1, errors: 0, inputTokens: 2, outputTokens: 0, costUsd: 0 };
    const props = {
      companyId: "company",
      budgets: [],
      ledger: [],
      aiUsage: [
        { ...row, model: "test-preview-embedding", spendBreakdown: { realUsd: null, simulatedUsd: 0, unverifiedUsd: null } },
        { ...row, model: "non-simulated-embedding", spendBreakdown: { realUsd: 0, simulatedUsd: null, unverifiedUsd: null } },
        { ...row, model: "unknown-embedding", spendBreakdown: { realUsd: null, simulatedUsd: null, unverifiedUsd: 0 } },
      ],
    };
    const quiet = html(createElement(FinanceCenter, { ...props, quiet: true }));
    expect(quiet.match(/Simulated · no real charge/g)).toHaveLength(1);
    expect(quiet).toMatch(/test-preview-embedding.*?<span>\$0\.0000<\/span><span[^>]*>Simulated · no real charge/);
    expect(quiet).not.toContain("Unverified");
    const legacy = html(createElement(FinanceCenter, props));
    expect(legacy).toMatch(/test-preview-embedding.*?\$0\.0000/);
    expect(legacy).not.toMatch(/Simulated|Unverified/);
  });
  it("does not turn absent lead values into a zero pipeline", () => {
    const snapshot = { leads: [], campaigns: [], outbound: [], outbox: [] } as unknown as GrowthSnapshot;
    const growth = createElement(GrowthPipeline, { companyId: "real-company", initial: snapshot });
    expect(html(growth)).not.toContain("Not available");
    expect(html(createElement(QuietSpecialistProvider, { surface: "growth", children: growth })).match(/Not available/g)).toHaveLength(2);
  });
  it("keeps all grouped work and business URLs available in the phone disclosure", () => {
    const current = WORKSPACE_ROUTES.find((route) => route.suffix === "/finance")!;
    const result = html(createElement(QuietWorkNavigation, { base: "/app/c/company", current }));
    const mobile = result.slice(result.indexOf('<details class="q-work-navigation-mobile"'));
    expect(mobile).toContain("<strong>Finance</strong>");
    for (const route of WORKSPACE_ROUTES.filter((route) => route.group === "work")) expect(mobile).toContain(`href="/app/c/company${route.suffix}"`);
    expect(mobile).toContain('aria-current="page"');
    expect(mobile).not.toContain("<select");
  });
});
