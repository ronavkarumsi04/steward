import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";

const id = (name = "id") => text(name).primaryKey().default(sql`gen_random_uuid()::text`);
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();
const json = <T>(name: string) => jsonb(name).$type<T>();

// ---------- Identity ----------
export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull(),
  emailVerifiedAt: ts("email_verified_at"),
  signupSource: text("signup_source").notNull().default("legacy"),
  passwordHash: text("password_hash"),
  name: text("name").notNull().default(""),
  avatarUrl: text("avatar_url"),
  /** BCP 47 tag of the interface language the person chose; "en" until they pick another. */
  locale: text("locale").notNull().default("en"),
  isSuperadmin: boolean("is_superadmin").notNull().default(false),
  // Optional marketing consent, kept separate from the contractual clickwrap: consent must be a
  // distinct, freely given act, and it has to be withdrawable without affecting the account.
  marketingOptInAt: ts("marketing_opt_in_at"),
  marketingOptOutAt: ts("marketing_opt_out_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("users_email_idx").on(sql`lower(${t.email})`), index("users_self_serve_created_idx").on(t.createdAt).where(sql`${t.signupSource} = 'self_serve'`)]);

export const waitlistEntries = pgTable("waitlist_entries", {
  id: id(),
  email: text("email").notNull(),
  name: text("name"),
  note: text("note"),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  reason: text("reason").notNull(),
  createdAt: createdAt(),
  admittedAt: ts("admitted_at"),
  admittedBy: text("admitted_by").references(() => users.id, { onDelete: "set null" }),
  tokenHash: text("token_hash"),
  admissionExpiresAt: ts("admission_expires_at"),
  registeredAt: ts("registered_at"),
  userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
}, (t) => [uniqueIndex("waitlist_email_idx").on(t.email), uniqueIndex("waitlist_token_idx").on(t.tokenHash)]);

export const sessions = pgTable("sessions", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  expiresAt: ts("expires_at").notNull(),
  lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("sessions_token_idx").on(t.tokenHash), index("sessions_user_idx").on(t.userId)]);

export const emailVerifications = pgTable("email_verifications", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  purpose: text("purpose").notNull(), // verify_email | reset_password
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: createdAt(),
});

export const oauthIdentities = pgTable("oauth_identities", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  providerUserId: text("provider_user_id").notNull(),
  email: text("email"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("oauth_identity_idx").on(t.provider, t.providerUserId)]);

// ---------- Tenancy ----------
export const organizations = pgTable("organizations", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  settings: json<Record<string, unknown>>("settings").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("org_slug_idx").on(t.slug)]);

/**
 * A phone (or desk browser) that asked to be told when something is waiting on its person. One row per browser
 * push endpoint; a push the endpoint rejects for good (404/410) deletes the row, so the list stays honest.
 */
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent").notNull().default(""),
  createdAt: createdAt(),
  lastUsedAt: ts("last_used_at"),
}, (t) => [uniqueIndex("push_subscriptions_endpoint_idx").on(t.endpoint), index("push_subscriptions_user_idx").on(t.userId)]);

export const memberships = pgTable("memberships", {
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role").notNull(), // owner|admin|member|viewer
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.organizationId, t.userId] })]);

export const invitations = pgTable("invitations", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role").notNull(),
  tokenHash: text("token_hash").notNull(),
  invitedBy: text("invited_by").notNull(),
  expiresAt: ts("expires_at").notNull(),
  acceptedAt: ts("accepted_at"),
  createdAt: createdAt(),
});

export const companies = pgTable("companies", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  status: text("status").notNull().default("active"), // active|paused|archived
  autonomyLevel: integer("autonomy_level").notNull().default(2),
  outboundPaused: boolean("outbound_paused").notNull().default(false),
  // Superseded by the builtin `signal_review` reaction rule (migration 0010 back-filled it from this column).
  // Kept because migrations are additive: the column is the record of what the company had switched on, while
  // `reaction_rules` is the one place that now decides whether a signal wakes an agent.
  signalAutoReview: boolean("signal_auto_review").notNull().default(false),
  timezone: text("timezone").notNull().default("UTC"),
  quietHours: json<{ start: string; end: string } | null>("quiet_hours"),
  settings: json<Record<string, unknown>>("settings").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("company_slug_idx").on(t.organizationId, t.slug), index("company_org_idx").on(t.organizationId)]);

export const companyProfiles = pgTable("company_profiles", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  profile: json<Record<string, unknown>>("profile").notNull(),
  source: text("source").notNull().default("user"), // user|agent|ingestion
  createdBy: json<Record<string, unknown>>("created_by").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("company_profile_version_idx").on(t.companyId, t.version)]);

export const goals = pgTable("goals", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  metric: text("metric"),
  target: text("target"),
  horizon: text("horizon"),
  status: text("status").notNull().default("active"),
  priority: integer("priority").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("goals_company_idx").on(t.companyId)]);

// ---------- Agents, tasks, runs ----------
export const agents = pgTable("agents", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  systemPrompt: text("system_prompt").notNull().default(""),
  enabled: boolean("enabled").notNull().default(true),
  toolAllowlist: json<string[]>("tool_allowlist").notNull().default([]),
  routingPolicy: json<Record<string, unknown>>("routing_policy").notNull().default({}),
  maxIterations: integer("max_iterations").notNull().default(24),
  budgetUsdPerRun: numeric("budget_usd_per_run", { precision: 12, scale: 4 }),
  config: json<Record<string, unknown>>("config").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("agents_company_idx").on(t.companyId)]);

export const agentSchedules = pgTable("agent_schedules", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  agentId: text("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  cron: text("cron").notNull(),
  timezone: text("timezone").notNull().default("UTC"),
  instruction: text("instruction").notNull().default(""),
  enabled: boolean("enabled").notNull().default(true),
  temporalScheduleId: text("temporal_schedule_id"),
  lastFiredAt: ts("last_fired_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("schedules_company_idx").on(t.companyId)]);

export const projects = pgTable("projects", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  objective: text("objective").notNull().default(""),
  status: text("status").notNull().default("active"),
  successSignal: text("success_signal").notNull().default(""),
  nextStep: text("next_step").notNull().default(""),
  createdBy: json<Record<string, unknown>>("created_by").notNull().default({}),
  repoIntegrationId: text("repo_integration_id"),
  repoFullName: text("repo_full_name"),
  defaultBranch: text("default_branch").notNull().default("main"),
  deployIntegrationId: text("deploy_integration_id"),
  deployProjectId: text("deploy_project_id"),
  productionUrl: text("production_url"),
  sandboxImage: text("sandbox_image"),
  config: json<Record<string, unknown>>("config").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("projects_company_idx").on(t.companyId)]);

export const deployments = pgTable("deployments", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  externalId: text("external_id"),
  environment: text("environment").notNull().default("preview"),
  status: text("status").notNull(),
  url: text("url"),
  gitRef: text("git_ref"),
  runId: text("run_id"),
  logsUrl: text("logs_url"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("deployments_project_idx").on(t.projectId, t.createdAt)]);

export const tasks = pgTable("tasks", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  goalId: text("goal_id").references(() => goals.id, { onDelete: "set null" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  parentTaskId: text("parent_task_id"),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  status: text("status").notNull().default("todo"),
  priority: text("priority").notNull().default("medium"),
  assigneeAgentId: text("assignee_agent_id").references(() => agents.id, { onDelete: "set null" }),
  assigneeUserId: text("assignee_user_id"),
  createdBy: json<Record<string, unknown>>("created_by").notNull(),
  dueAt: ts("due_at"),
  result: json<Record<string, unknown> | null>("result"),
  labels: json<string[]>("labels").notNull().default([]),
  position: integer("position").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  completedAt: ts("completed_at"),
}, (t) => [index("tasks_company_status_idx").on(t.companyId, t.status), index("tasks_company_created_idx").on(t.companyId, t.createdAt), index("tasks_project_idx").on(t.projectId, t.createdAt)]);

export const taskDependencies = pgTable("task_dependencies", {
  taskId: text("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
  dependsOnTaskId: text("depends_on_task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.taskId, t.dependsOnTaskId] })]);

export const agentRuns = pgTable("agent_runs", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  agentId: text("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
  taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  conversationId: text("conversation_id"),
  trigger: json<Record<string, unknown>>("trigger").notNull(),
  status: text("status").notNull().default("queued"),
  intent: text("intent").notNull().default(""),
  plan: json<Record<string, unknown> | null>("plan"),
  result: json<Record<string, unknown> | null>("result"),
  error: text("error"),
  workflowId: text("workflow_id"),
  workflowRunId: text("workflow_run_id"),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  iterations: integer("iterations").notNull().default(0),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("runs_company_created_idx").on(t.companyId, t.createdAt), index("runs_task_idx").on(t.taskId), index("runs_project_idx").on(t.projectId, t.createdAt), uniqueIndex("runs_workflow_idx").on(t.workflowId)]);

export const agentRunSteps = pgTable("agent_run_steps", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull(),
  runId: text("run_id").notNull().references(() => agentRuns.id, { onDelete: "cascade" }),
  stepIndex: integer("step_index").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull().default(""),
  status: text("status").notNull().default("running"),
  input: json<unknown>("input"),
  output: json<unknown>("output"),
  error: text("error"),
  idempotencyKey: text("idempotency_key"),
  startedAt: ts("started_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
  durationMs: integer("duration_ms"),
}, (t) => [uniqueIndex("run_steps_idx").on(t.runId, t.stepIndex)]);

export const aiCalls = pgTable("ai_calls", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id"),
  runId: text("run_id"),
  stepId: text("step_id"),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  purpose: text("purpose").notNull().default("chat"),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  cachedTokens: integer("cached_tokens").notNull().default(0),
  reasoningTokens: integer("reasoning_tokens").notNull().default(0),
  latencyMs: integer("latency_ms").notNull().default(0),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
  costEstimated: boolean("cost_estimated").notNull().default(true),
  simulated: boolean("simulated"),
  status: text("status").notNull(), // ok|error
  errorCode: text("error_code"),
  retries: integer("retries").notNull().default(0),
  routingReason: text("routing_reason").notNull().default(""),
  createdAt: createdAt(),
}, (t) => [index("ai_calls_company_created_idx").on(t.companyId, t.createdAt), index("ai_calls_run_idx").on(t.runId)]);

export const toolCalls = pgTable("tool_calls", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull(),
  runId: text("run_id").notNull(),
  stepId: text("step_id"),
  toolName: text("tool_name").notNull(),
  input: json<unknown>("input"),
  output: json<unknown>("output"),
  status: text("status").notNull(),
  risk: text("risk").notNull(),
  policyDecision: json<Record<string, unknown>>("policy_decision"),
  approvalId: text("approval_id"),
  idempotencyKey: text("idempotency_key"),
  durationMs: integer("duration_ms"),
  createdAt: createdAt(),
}, (t) => [index("tool_calls_run_idx").on(t.runId), uniqueIndex("tool_calls_idem_idx").on(t.idempotencyKey)]);

// ---------- Approvals, policies, budgets ----------
export const approvals = pgTable("approvals", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  runId: text("run_id"),
  taskId: text("task_id"),
  agentId: text("agent_id"),
  action: text("action").notNull(),
  reason: text("reason").notNull(),
  payload: json<Record<string, unknown>>("payload").notNull(),
  risk: text("risk").notNull(),
  dimension: text("dimension").notNull(),
  estimatedCostUsd: numeric("estimated_cost_usd", { precision: 12, scale: 4 }),
  affectedSystem: text("affected_system").notNull(),
  alternatives: json<string[]>("alternatives").notNull().default([]),
  warnings: json<string[]>("warnings").notNull().default([]),
  status: text("status").notNull().default("pending"),
  resolvedBy: text("resolved_by"),
  resolution: json<Record<string, unknown> | null>("resolution"),
  resolvedAt: ts("resolved_at"),
  expiresAt: ts("expires_at").notNull(),
  workflowId: text("workflow_id"),
  createdAt: createdAt(),
}, (t) => [index("approvals_company_status_idx").on(t.companyId, t.status)]);

export const policies = pgTable("policies", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  dimension: text("dimension").notNull(),
  mode: text("mode").notNull(),
  maxRiskWithoutApproval: text("max_risk_without_approval"),
  limits: json<Record<string, number>>("limits").notNull().default({}),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("policies_dim_idx").on(t.companyId, t.dimension)]);

export const budgets = pgTable("budgets", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  category: text("category").notNull(), // ai|infra|ads|messaging|payments|total
  period: text("period").notNull().default("monthly"),
  limitUsd: numeric("limit_usd", { precision: 12, scale: 2 }).notNull(),
  softThresholdPct: integer("soft_threshold_pct").notNull().default(80),
  hardStop: boolean("hard_stop").notNull().default(true),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("budgets_cat_idx").on(t.companyId, t.category, t.period)]);

export const budgetLedger = pgTable("budget_ledger", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull(),
  category: text("category").notNull(),
  amountUsd: numeric("amount_usd", { precision: 12, scale: 6 }).notNull(),
  kind: text("kind").notNull(), // reserve|settle|release|charge
  simulated: boolean("simulated"),
  refType: text("ref_type"),
  refId: text("ref_id"),
  periodKey: text("period_key").notNull(), // YYYY-MM
  createdAt: createdAt(),
}, (t) => [index("ledger_company_period_idx").on(t.companyId, t.periodKey, t.category)]);

// ---------- Memory ----------
export const memories = pgTable("memories", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  scope: text("scope").notNull().default("company"), // company|agent:<id>|conversation:<id>|run:<id>
  title: text("title").notNull().default(""),
  content: text("content").notNull(),
  embedding: vector("embedding", { dimensions: 1536 }),
  embeddingModel: text("embedding_model"),
  source: json<Record<string, unknown>>("source").notNull().default({}),
  confidence: numeric("confidence", { precision: 4, scale: 3 }).notNull().default("0.700"),
  importance: integer("importance").notNull().default(5),
  tags: json<string[]>("tags").notNull().default([]),
  createdByRunId: text("created_by_run_id"),
  expiresAt: ts("expires_at"),
  supersededBy: text("superseded_by"),
  /** When the row that replaced this one was written. Kept beside `supersededBy` so "what did we believe then" has a date. */
  supersededAt: ts("superseded_at"),
  /** Who corrected it and when — a correction that cannot be attributed is a sentence nobody stands behind. */
  correctedBy: json<Record<string, unknown>>("corrected_by"),
  correctedAt: ts("corrected_at"),
  /** How many times a person (or a second writer) has confirmed this is true; a confirmation is a vote, not an edit. */
  confirmations: integer("confirmations").notNull().default(0),
  lastConfirmedAt: ts("last_confirmed_at"),
  /**
   * The thing a memory is *about*, when it is about one of the company's known things (ADR-0022).
   *
   * This does not copy the entity and it does not create one — `entities` owns identity, and a memory points at
   * it the way every other row does. Set null rather than cascade because a fact outlives the thing it named.
   */
  aboutEntityId: text("about_entity_id").references(() => entities.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("memories_company_kind_idx").on(t.companyId, t.kind),
  index("memories_fts_idx").using("gin", sql`to_tsvector('english', coalesce(${t.title}, '') || ' ' || ${t.content})`),
  index("memories_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
  /** The review queue: an automatic memory that is about to expire and has never been confirmed. */
  index("memories_review_idx").on(t.companyId, t.expiresAt),
]);

/**
 * Every version a memory has had, newest last (ADR-0022).
 *
 * A correction is not an overwrite. When the words change, the words that were replaced are kept here with the
 * author and the reason, so the question "what did this say before, and who changed it" has an answer that does
 * not depend on anyone having taken a screenshot. It is the same shape as document versions, deliberately: one
 * way of saying "this row has a history" in this product rather than two.
 */
export const memoryRevisions = pgTable("memory_revisions", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  memoryId: text("memory_id").notNull().references(() => memories.id, { onDelete: "cascade" }),
  title: text("title").notNull().default(""),
  content: text("content").notNull(),
  /** corrected | superseded | merged — why this version was replaced, in the writer's own vocabulary. */
  reason: text("reason").notNull().default(""),
  author: json<Record<string, unknown>>("author").notNull().default({}),
  createdAt: createdAt(),
}, (t) => [index("memory_revisions_memory_idx").on(t.memoryId, t.createdAt)]);

export const decisions = pgTable("decisions", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  rationale: text("rationale").notNull().default(""),
  decidedBy: json<Record<string, unknown>>("decided_by").notNull(),
  runId: text("run_id"),
  taskId: text("task_id"),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  status: text("status").notNull().default("active"),
  createdAt: createdAt(),
}, (t) => [index("decisions_company_idx").on(t.companyId, t.createdAt), index("decisions_project_idx").on(t.projectId, t.createdAt)]);

/**
 * What the company knows about the world: people, companies, competitors, products, tools.
 *
 * The identity of one of these is (company, type, `normalizedName`) rather than its name, because two ways of
 * writing a name are the same thing and a graph that treats them as two nodes is a graph nobody can trust. The
 * fold is deliberately narrow — case, surrounding space, runs of space, trailing punctuation — and everything
 * wider than that is a *merge*, which is a decision with an author rather than a regex: `Acme, Inc.` and
 * `Acme Inc` are one company, and only a person can say so about `Acme` and `ACME Corp`.
 *
 * A merge keeps both spellings in `aliases`. Losing one on the way in would be losing the answer to "why is this
 * not two rows?", which is exactly the question somebody will ask in six months.
 */
export const entities = pgTable("entities", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  type: text("type").notNull(), // person|company|product|competitor|tool|other
  name: text("name").notNull(),
  /** The name folded to one spelling. Unique per (company, type): this is what makes two names one thing. */
  normalizedName: text("normalized_name").notNull(),
  /** Other spellings this company has written the same thing as. Kept when a duplicate is merged into this row. */
  aliases: json<string[]>("aliases").notNull().default([]),
  attributes: json<Record<string, unknown>>("attributes").notNull().default({}),
  /** How sure whoever wrote it was. Shown as it is; never used to hide or to decide anything on its own. */
  confidence: numeric("confidence", { precision: 4, scale: 3 }).notNull().default("0.700"),
  /** Who put it here — founder|agent — and the run that did, so a claim can be traced back to its author. */
  source: text("source").notNull().default("founder"),
  firstSeenRunId: text("first_seen_run_id"),
  lastConfirmedAt: ts("last_confirmed_at").notNull().defaultNow(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("entities_identity_idx").on(t.companyId, t.type, t.normalizedName), index("entities_company_type_idx").on(t.companyId, t.type, t.name)]);

/**
 * A claim that one of those things is connected to something the company has a row for.
 *
 * Deliberately not a copy of the row it points at: the target is named by (kind, id) and resolved at read time,
 * so a link can never disagree with the thing it is about. What that costs is a target that has since been
 * deleted, and the answer is to *say* so — a link whose row is gone is reported as dangling and can be dropped
 * in one act — rather than to cascade from here into nine tables, or to hide the link and let a founder wonder
 * why a competitor lost its evidence.
 *
 * The unique index is the claim itself: the same entity connected to the same thing by the same relation is one
 * row, so recording it twice is idempotent instead of doubling a neighborhood.
 */
export const entityLinks = pgTable("entity_links", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  entityId: text("entity_id").notNull().references(() => entities.id, { onDelete: "cascade" }),
  relation: text("relation").notNull(),
  /** A graph node kind: project|task|run|decision|document|memory|artifact|signal|contact|server|entity. */
  targetKind: text("target_kind").notNull(),
  targetId: text("target_id").notNull(),
  /** Why this is here, in the words of whoever wrote it. Empty is allowed; a claim needs an author, not a reason. */
  note: text("note").notNull().default(""),
  source: text("source").notNull().default("founder"), // founder|agent
  createdByRunId: text("created_by_run_id"),
  createdByUserId: text("created_by_user_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("entity_links_claim_idx").on(t.companyId, t.entityId, t.relation, t.targetKind, t.targetId),
  index("entity_links_entity_idx").on(t.entityId, t.createdAt),
  index("entity_links_target_idx").on(t.companyId, t.targetKind, t.targetId),
]);

// ---------- Conversations ----------
export const conversations = pgTable("conversations", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  title: text("title").notNull().default("New conversation"),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  agentId: text("agent_id"),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("conversations_company_idx").on(t.companyId, t.updatedAt), index("conversations_project_idx").on(t.projectId, t.updatedAt)]);

export const messages = pgTable("messages", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  role: text("role").notNull(), // user|assistant|system|tool
  content: text("content").notNull(),
  parts: json<unknown[]>("parts").notNull().default([]),
  runId: text("run_id"),
  status: text("status").notNull().default("complete"),
  createdAt: createdAt(),
}, (t) => [index("messages_conv_idx").on(t.conversationId, t.createdAt)]);

// ---------- Providers, integrations, credentials ----------
export const providerCredentials = pgTable("provider_credentials", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  companyId: text("company_id"),
  providerType: text("provider_type").notNull(),
  label: text("label").notNull(),
  authMethod: text("auth_method").notNull(),
  baseUrl: text("base_url"),
  config: json<Record<string, unknown>>("config").notNull().default({}),
  secret: json<Record<string, unknown> | null>("secret"), // Envelope
  secretLast4: text("secret_last4"),
  secretFingerprint: text("secret_fingerprint"),
  status: text("status").notNull().default("unverified"),
  lastVerifiedAt: ts("last_verified_at"),
  lastError: text("last_error"),
  enabled: boolean("enabled").notNull().default(true),
  priority: integer("priority").notNull().default(100),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("provider_creds_org_idx").on(t.organizationId)]);

export const modelPreferences = pgTable("model_preferences", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  purpose: text("purpose").notNull(), // default|planning|coding|research|cheap|embedding
  routingPolicy: json<Record<string, unknown>>("routing_policy").notNull(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("model_prefs_idx").on(t.companyId, t.purpose)]);

export const integrations = pgTable("integrations", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  companyId: text("company_id").references(() => companies.id, { onDelete: "cascade" }),
  type: text("type").notNull(), // github|vercel|resend|...
  label: text("label").notNull(),
  status: text("status").notNull().default("disconnected"),
  authKind: text("auth_kind").notNull(), // oauth|api_key|token|webhook
  externalAccountId: text("external_account_id"),
  scopes: json<string[]>("scopes").notNull().default([]),
  config: json<Record<string, unknown>>("config").notNull().default({}),
  lastError: text("last_error"),
  lastCheckedAt: ts("last_checked_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("integrations_company_idx").on(t.companyId, t.type)]);

export const integrationCredentials = pgTable("integration_credentials", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  integrationId: text("integration_id").notNull().references(() => integrations.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // access_token|refresh_token|api_key|secret
  secret: json<Record<string, unknown>>("secret").notNull(), // Envelope
  expiresAt: ts("expires_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("integration_creds_idx").on(t.integrationId, t.kind)]);

export const oauthStates = pgTable("oauth_states", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id"),
  userId: text("user_id").notNull(),
  provider: text("provider").notNull(),
  stateHash: text("state_hash").notNull(),
  codeVerifier: text("code_verifier"),
  redirectTo: text("redirect_to"),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("oauth_state_idx").on(t.stateHash)]);

export const apiKeys = pgTable("api_keys", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  companyId: text("company_id"),
  name: text("name").notNull(),
  keyHash: text("key_hash").notNull(),
  prefix: text("prefix").notNull(),
  scopes: json<string[]>("scopes").notNull().default([]),
  createdBy: text("created_by").notNull(),
  lastUsedAt: ts("last_used_at"),
  revokedAt: ts("revoked_at"),
  expiresAt: ts("expires_at"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("api_keys_hash_idx").on(t.keyHash)]);

export const webhooks = pgTable("webhooks", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  secret: json<Record<string, unknown>>("secret").notNull(),
  eventTypes: json<string[]>("event_types").notNull().default([]),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: createdAt(),
});

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: id(),
  organizationId: text("organization_id"),
  direction: text("direction").notNull(), // inbound|outbound
  provider: text("provider").notNull(),
  externalId: text("external_id"),
  webhookId: text("webhook_id"),
  eventId: text("event_id"),
  status: text("status").notNull(),
  attempts: integer("attempts").notNull().default(0),
  responseCode: integer("response_code"),
  payload: json<unknown>("payload"),
  error: text("error"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("webhook_replay_idx").on(t.provider, t.externalId), index("webhook_deliveries_created_idx").on(t.createdAt)]);

export const businessSignals = pgTable("business_signals", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  integrationId: text("integration_id").references(() => integrations.id, { onDelete: "set null" }),
  provider: text("provider").notNull(),
  externalId: text("external_id").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  summary: text("summary").notNull().default(""),
  severity: text("severity").notNull().default("info"), // info|positive|warning|critical
  state: text("state").notNull().default("unread"), // unread|reviewing|reviewed|dismissed
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  customerRef: text("customer_ref"),
  data: json<Record<string, unknown>>("data").notNull().default({}),
  reviewRunId: text("review_run_id").references(() => agentRuns.id, { onDelete: "set null" }),
  occurredAt: ts("occurred_at").notNull().defaultNow(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  // Deduplication is per tenant: the same external id from two different companies must not collide
  // (or, worse, let one company's signal block another's).
  uniqueIndex("business_signals_company_provider_external_idx").on(t.companyId, t.provider, t.externalId),
  index("business_signals_company_state_idx").on(t.companyId, t.state, t.occurredAt),
  index("business_signals_project_idx").on(t.projectId, t.occurredAt),
]);

// ---------- Reactions ----------
/**
 * A founder's standing answer to "when this is recorded, that agent does this". One row per rule, so the
 * rule that caused a run is a row rather than a sentence in a prompt: it can be paused, capped, and pointed
 * at from the run it produced.
 */
export const reactionRules = pgTable("reaction_rules", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  agentId: text("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  source: text("source").notNull(), // signal | event
  /** Signal kinds (payment.completed) or recorded event types (task.completed) this rule answers to. */
  matchKinds: json<string[]>("match_kinds").notNull().default([]),
  matchSeverities: json<string[]>("match_severities").notNull().default([]),
  /** Optional narrowing to one project; null means the whole company. */
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  /** What the agent is asked to do. The event's evidence is appended by the engine, never invented. */
  instruction: text("instruction").notNull(),
  /** Ceiling on runs this rule may start per rolling hour. Zero means the rule is paused by its cap. */
  maxRunsPerHour: integer("max_runs_per_hour").notNull().default(6),
  cooldownMinutes: integer("cooldown_minutes").notNull().default(0),
  /** Set by the default Senior-review rule so the Signals setting can find it again. */
  builtin: text("builtin"), // signal_review | null
  lastFiredAt: ts("last_fired_at"),
  fireCount: integer("fire_count").notNull().default(0),
  createdBy: json<Record<string, unknown>>("created_by").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("reaction_rules_company_idx").on(t.companyId, t.enabled),
  uniqueIndex("reaction_rules_builtin_idx").on(t.companyId, t.builtin),
]);

/**
 * The ledger of what a reaction did, and — just as importantly — why it did nothing. One row per rule per
 * source record: the unique index is the one-fire guarantee, so a webhook redelivery, a replayed sweep, or
 * two workers racing can never start the same work twice.
 */
export const reactionFires = pgTable("reaction_fires", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  // Kept when the rule is deleted: the ledger is the record of what the system did, and "this rule started these
  // runs" is history a founder may need long after they stopped wanting the rule.
  ruleId: text("rule_id").references(() => reactionRules.id, { onDelete: "set null" }),
  agentId: text("agent_id"),
  runId: text("run_id").references(() => agentRuns.id, { onDelete: "set null" }),
  status: text("status").notNull(), // started | queued | skipped | failed
  reason: text("reason"),
  source: text("source").notNull(), // signal | event
  sourceId: text("source_id").notNull(),
  sourceKind: text("source_kind").notNull(),
  severity: text("severity"),
  projectId: text("project_id"),
  detail: json<Record<string, unknown>>("detail").notNull().default({}),
  createdAt: createdAt(),
}, (t) => [
  // One *fire* per record, forever: a status that started (or tried to start) work is claimed. A refusal is
  // deliberately outside this index — see the comment on `reaction_fires_skips_idx`.
  uniqueIndex("reaction_fires_once_idx").on(t.companyId, t.ruleId, t.source, t.sourceId).where(sql`${t.status} <> 'skipped'`),
  // At most one refusal per record per rule: a refusal records why nothing ran *then* and is updated if the
  // record is offered again, because a refusal must not consume a record the way a fire does.
  uniqueIndex("reaction_fires_skips_idx").on(t.companyId, t.ruleId, t.source, t.sourceId).where(sql`${t.status} = 'skipped'`),
  index("reaction_fires_company_idx").on(t.companyId, t.createdAt),
  index("reaction_fires_rule_idx").on(t.ruleId, t.status, t.createdAt),
]);

// ---------- Workflows ----------

/**
 * A workflow: a drawing of the standing work a company does by itself, and the rows that carry it out.
 *
 * `nodes` is a draft. What runs is whatever the bindings below name, so editing a drawing changes nothing
 * until it is published — the same draft/publish split a website has, for the same reason: a founder must be
 * able to change their mind about unattended work without that change being the thing that happens.
 */
export const workflows = pgTable("workflows", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  /** The drawn graph: trigger nodes, an optional filter, one agent, an optional limit. Ordered as drawn. */
  nodes: json<Array<Record<string, unknown>>>("nodes").notNull().default([]),
  /** How many times this workflow has been published. Zero means it has never run anything. */
  revision: integer("revision").notNull().default(0),
  publishedAt: ts("published_at"),
  createdBy: json<Record<string, unknown>>("created_by").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("workflows_company_idx").on(t.companyId, t.enabled)]);

/**
 * What each trigger in a drawing published. The binding is how the surface can show a founder the live rule
 * behind a node, notice that the rule was edited somewhere else, and know which rows are its own to remove.
 * `target_id` deliberately has no foreign key: a row deleted by hand is exactly the state the workflow must be
 * able to report instead of failing to read itself.
 */
export const workflowBindings = pgTable("workflow_bindings", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  workflowId: text("workflow_id").notNull().references(() => workflows.id, { onDelete: "cascade" }),
  /** The trigger node's id inside the drawing, which is what survives an edit. */
  triggerId: text("trigger_id").notNull(),
  targetKind: text("target_kind").notNull(), // rule | schedule
  targetId: text("target_id").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  // One row per trigger per workflow: republishing updates the row a trigger already owns rather than
  // creating a second one, which is what keeps a rule's fire history attached to the rule a founder watches.
  uniqueIndex("workflow_bindings_trigger_idx").on(t.workflowId, t.triggerId),
  index("workflow_bindings_company_idx").on(t.companyId, t.targetKind, t.targetId),
]);

// ---------- MCP servers ----------

/**
 * An installed MCP server: somebody else's tools, brought into a company on purpose.
 *
 * `slug` is the identity that matters and `name` is only what it is called. Tool names are built from the slug
 * (`mcp.<slug>.<tool>`), so a rename must not silently change which tools an agent was granted, and the unique
 * index on `(company_id, slug)` is what makes "two servers cannot mean the same thing" true in the database
 * rather than in a check somebody could forget.
 *
 * The transport columns are all nullable at the database level and one group is filled in, because a CHECK
 * constraint here would be a second place for the vocabulary to live: the install is validated once, in
 * `validateMcpInstall`, and an install that fails it is never written.
 */
export const mcpServers = pgTable("mcp_servers", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  /** What the founder says this server is for, in their own words. */
  purpose: text("purpose").notNull().default(""),
  transport: text("transport").notNull(), // stdio | http | sse
  /** stdio: the program, its arguments, the variables it is given, and where it runs. */
  command: text("command"),
  args: json<string[]>("args").notNull().default([]),
  env: json<Record<string, string>>("env").notNull().default({}),
  cwd: text("cwd"),
  /** http and sse: the address, and the headers the request carries. */
  url: text("url"),
  headers: json<Record<string, string>>("headers").notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  /** When the tool list behind this install was last read from the server itself. */
  lastInspectedAt: ts("last_inspected_at"),
  /**
   * Why the last inspection failed, or null. A server that cannot be reached is a condition of the install and
   * not a failure of the request that asked, so it is stored and shown beside the server rather than returned as
   * an error the surface would have to guess the meaning of.
   */
  lastError: text("last_error"),
  installedBy: json<Record<string, unknown>>("installed_by").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("mcp_servers_slug_idx").on(t.companyId, t.slug), index("mcp_servers_company_idx").on(t.companyId, t.enabled)]);

/**
 * What one install may do: every tool the server offered when it was last inspected, and the band Steward puts
 * on it.
 *
 * The row is the record of an *inspection*, not a cache of a live server, and that is deliberate: an agent run
 * builds its tool list from these rows rather than from a handshake, so a run never waits on somebody else's
 * process to start, and the surface can always answer what a server may do without reaching the network. A server
 * whose tools changed is reported as drift on the next inspection (`added`, `removed`, `changed`) rather than
 * quietly replacing what a founder read.
 *
 * `name` is what the server answers to and `tool_name` is what Steward calls it. Both are stored because a rename
 * upstream must not change which tool an agent was granted, and because the call has to send the server the name
 * it knows.
 */
export const mcpTools = pgTable("mcp_tools", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  serverId: text("server_id").notNull().references(() => mcpServers.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  toolName: text("tool_name").notNull(),
  description: text("description").notNull().default(""),
  inputSchema: json<Record<string, unknown>>("input_schema").notNull().default({}),
  /** The server's own claims about the tool, kept verbatim so the derivation can be re-read later. */
  annotations: json<McpToolAnnotationsShape>("annotations").notNull().default({}),
  risk: text("risk").notNull(),
  sideEffects: text("side_effects").notNull(),
  idempotent: boolean("idempotent").notNull().default(false),
  dimension: text("dimension"),
  /** Where the band came from: a company's override, the server's hint, the name, or nothing at all. */
  riskSource: text("risk_source").notNull(),
  /** One sentence saying what this tool may do and why we think so, as the founder reads it. */
  riskReason: text("risk_reason").notNull().default(""),
  /** Widened by default and narrowed on purpose: a founder can refuse one tool without removing the server. */
  enabled: boolean("enabled").notNull().default(true),
  firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
  lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("mcp_tools_name_idx").on(t.serverId, t.name), index("mcp_tools_company_idx").on(t.companyId, t.enabled)]);

/** The protocol's own annotation block, as far as Steward reads it. Kept loose on purpose. */
export interface McpToolAnnotationsShape {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  [key: string]: unknown;
}

// ---------- Companion devices ----------
export const companionDevices = pgTable("companion_devices", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  name: text("name").notNull(),
  deviceKeyHash: text("device_key_hash"),
  pairingCodeHash: text("pairing_code_hash"),
  pairingExpiresAt: ts("pairing_expires_at"),
  capabilities: json<string[]>("capabilities").notNull().default([]),
  status: text("status").notNull().default("pairing"), // pairing|paired|revoked
  lastSeenAt: ts("last_seen_at"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("companion_key_idx").on(t.deviceKeyHash)]);

// ---------- Events & audit ----------
export const events = pgTable("events", {
  seq: bigserial("seq", { mode: "number" }).primaryKey(),
  id: text("id").notNull().default(sql`gen_random_uuid()::text`),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id"),
  type: text("type").notNull(),
  actor: json<Record<string, unknown>>("actor").notNull(),
  payload: json<Record<string, unknown>>("payload").notNull().default({}),
  correlation: json<Record<string, string>>("correlation").notNull().default({}),
  createdAt: createdAt(),
}, (t) => [index("events_company_seq_idx").on(t.companyId, t.seq), index("events_org_seq_idx").on(t.organizationId, t.seq), index("events_created_idx").on(t.createdAt)]);

/**
 * Where a deployment-wide sweep got to in a log that is append-only and shared by every tenant. The event
 * log is the source of truth; this is only a bookmark, so losing it re-reads a window rather than losing or
 * repeating work (the reaction ledger refuses duplicates either way).
 */
export const workerCursors = pgTable("worker_cursors", {
  name: text("name").primaryKey(),
  seq: bigint("seq", { mode: "number" }).notNull().default(0),
  updatedAt: updatedAt(),
});

export const auditLog = pgTable("audit_log", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id"),
  actor: json<Record<string, unknown>>("actor").notNull(),
  action: text("action").notNull(),
  target: text("target"),
  metadata: json<Record<string, unknown>>("metadata").notNull().default({}),
  ip: text("ip"),
  createdAt: createdAt(),
}, (t) => [index("audit_org_idx").on(t.organizationId, t.createdAt)]);

// ---------- Engineering ----------

export const artifacts = pgTable("artifacts", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  runId: text("run_id"),
  taskId: text("task_id"),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  kind: text("kind").notNull(), // document|file|link|pr|deployment|report
  title: text("title").notNull(),
  mimeType: text("mime_type"),
  storageKey: text("storage_key"),
  url: text("url"),
  content: text("content"),
  sizeBytes: integer("size_bytes"),
  metadata: json<Record<string, unknown>>("metadata").notNull().default({}),
  createdAt: createdAt(),
}, (t) => [index("artifacts_company_idx").on(t.companyId, t.createdAt), index("artifacts_project_idx").on(t.projectId, t.createdAt)]);

// ---------- Sites ----------

/** One site per company. Its content is pages; its history is versions. */
export const sites = pgTable("sites", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  theme: json<Record<string, unknown>>("theme").notNull().default({}),
  createdBy: json<Record<string, unknown>>("created_by").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("sites_company_idx").on(t.companyId), index("sites_org_idx").on(t.organizationId)]);

/** A page: an address, a title, and the blocks that make it up, in order. */
export const sitePages = pgTable("site_pages", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  siteId: text("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  blocks: json<unknown[]>("blocks").notNull().default([]),
  position: integer("position").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  // Two pages of one site cannot share an address; the database says so rather than the renderer discovering it.
  uniqueIndex("site_pages_slug_idx").on(t.siteId, t.slug),
  index("site_pages_company_idx").on(t.companyId, t.position),
]);

/**
 * A published version: the whole model, the files it rendered to, and the digest that makes the two provable.
 * The model is stored rather than referenced, so a version can be rebuilt after the draft has moved on.
 */
export const siteVersions = pgTable("site_versions", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  siteId: text("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  number: integer("number").notNull(),
  model: json<Record<string, unknown>>("model").notNull(),
  files: json<unknown[]>("files").notNull(),
  digest: text("digest").notNull(),
  bytes: integer("bytes").notNull(),
  pageCount: integer("page_count").notNull(),
  fileCount: integer("file_count").notNull(),
  artifactId: text("artifact_id").references(() => artifacts.id, { onDelete: "set null" }),
  createdBy: json<Record<string, unknown>>("created_by").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("site_versions_number_idx").on(t.siteId, t.number), index("site_versions_company_idx").on(t.companyId, t.siteId, t.number)]);

// ---------- Code ----------

/**
 * An editing session over a repository. Nothing here is committed: a session is a set of proposed file changes a
 * founder builds in the IDE, and the commit is a run the session names.
 */
export const codeSessions = pgTable("code_sessions", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  /** `owner/repo`, the same spelling GitHub uses. */
  repo: text("repo").notNull(),
  baseRef: text("base_ref").notNull(),
  branch: text("branch").notNull(),
  title: text("title").notNull(),
  /** `draft` or `discarded`. Whether it was applied is read from the run, never asserted here. */
  state: text("state").notNull().default("draft"),
  applyRunId: text("apply_run_id"),
  createdBy: json<Record<string, unknown>>("created_by").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("code_sessions_company_idx").on(t.companyId, t.createdAt), index("code_sessions_run_idx").on(t.applyRunId)]);

/**
 * One proposed change to one file: the text as it is in the repository now, and the text it should have. A null
 * `contents` means deletion and a null `original` means the file is new, which is why both are nullable rather
 * than defaulted to "".
 */
export const codeChanges = pgTable("code_changes", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull().references(() => codeSessions.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  original: text("original"),
  contents: text("contents"),
  originalSha: text("original_sha"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  // One change per file per session: two proposals for the same path would mean the diff has two answers.
  uniqueIndex("code_changes_path_idx").on(t.sessionId, t.path),
  index("code_changes_company_idx").on(t.companyId, t.sessionId),
]);

// ---------- Browser sessions ----------

/**
 * One live-ish browser: a session an agent opened to look at a page, and the state a founder watches.
 *
 * The row is the truth and the browser process is a cache — the handle lives in whichever worker opened it, and
 * a handle that has gone away (restart, idle timer, eviction) is reopened and re-navigated to `url`, which is why
 * the current URL is a column rather than something reconstructed from the steps.
 */
export const browserSessions = pgTable("browser_sessions", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  /** The run that opened it. Null when a founder opened one directly, which is how a person checks a page. */
  runId: text("run_id"),
  agentId: text("agent_id"),
  /** `live`, `stopped`, `closed` or `failed`. Stopped is the founder's decision and is final for this session. */
  status: text("status").notNull().default("live"),
  /** Which provider is holding it: `playwright`, or `none` for a stack that has no browser at all. */
  provider: text("provider").notNull(),
  /** Where the page is now, and where it was first sent. */
  url: text("url").notNull(),
  startUrl: text("start_url").notNull(),
  title: text("title").notNull().default(""),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  stepCount: integer("step_count").notNull().default(0),
  frameCount: integer("frame_count").notNull().default(0),
  lastFrameId: text("last_frame_id"),
  lastAction: text("last_action"),
  lastActionAt: ts("last_action_at"),
  /** The last thing the page said for itself: console errors, notes, whether the last frame changed. */
  lastNote: text("last_note"),
  stoppedAt: ts("stopped_at"),
  stoppedBy: json<Record<string, unknown>>("stopped_by"),
  stopReason: text("stop_reason"),
  closedAt: ts("closed_at"),
  error: text("error"),
  createdBy: json<Record<string, unknown>>("created_by").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  // One live session per run: an agent that asks twice gets the session it already has, not a second browser.
  uniqueIndex("browser_sessions_run_live_idx").on(t.runId).where(sql`status = 'live'`),
  index("browser_sessions_company_idx").on(t.companyId, t.createdAt),
]);

/**
 * A frame: the page as it looked when one action finished, as a JPEG.
 *
 * Frames are not artifacts. An artifact is a durable thing a company keeps — a site bundle, a patch, a pull
 * request — and a session produces dozens of frames that are evidence about a moment, are large, and are
 * worthless once the session is over. Keeping them apart is what stops a run's artifact list from filling with
 * screenshots and what lets the frame rows be swept on their own schedule.
 */
export const browserFrames = pgTable("browser_frames", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull().references(() => browserSessions.id, { onDelete: "cascade" }),
  /** The one-based position of this frame within its session, so the history reads in order. */
  seq: integer("seq").notNull(),
  /** The sentence the step log shows: what was done immediately before this frame was taken. */
  action: text("action").notNull(),
  url: text("url").notNull(),
  title: text("title").notNull().default(""),
  mimeType: text("mime_type").notNull().default("image/jpeg"),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  bytes: integer("bytes").notNull(),
  /** sha256 over the image: two identical frames are one fact, and the second one is dropped. */
  digest: text("digest").notNull(),
  /** Base64 image bytes. Text rather than a blob store because Steward has no blob store, and 60 kB is a row. */
  data: text("data").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("browser_frames_seq_idx").on(t.sessionId, t.seq), index("browser_frames_company_idx").on(t.companyId, t.createdAt)]);

/**
 * Pictures a company asked for and keeps: a post image, a hero, a logo candidate. Unlike browser frames these
 * are deliverables, so they are never swept and each one is also an artifact of the run that made it. Base64
 * text rather than a blob store for the same reason frames are: Steward has no blob store, and a FLUX picture
 * is about a megabyte.
 */
export const images = pgTable("images", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  runId: text("run_id"),
  /** picture | logo — what the company asked for, which decides where the workspace shows it. */
  purpose: text("purpose").notNull().default("picture"),
  prompt: text("prompt").notNull(),
  model: text("model").notNull(),
  seed: integer("seed").notNull().default(0),
  mimeType: text("mime_type").notNull().default("image/png"),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  bytes: integer("bytes").notNull(),
  digest: text("digest").notNull(),
  data: text("data").notNull(),
  createdAt: createdAt(),
}, (t) => [index("images_company_idx").on(t.companyId, t.createdAt)]);

// ---------- Business ----------
export const contacts = pgTable("contacts", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  email: text("email"),
  name: text("name").notNull().default(""),
  company: text("company"),
  phone: text("phone"),
  source: text("source"),
  attributes: json<Record<string, unknown>>("attributes").notNull().default({}),
  optedOutAt: ts("opted_out_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("contacts_email_idx").on(t.companyId, sql`lower(${t.email})`)]);

export const suppressionList = pgTable("suppression_list", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull(),
  channel: text("channel").notNull(), // email|sms
  address: text("address").notNull(),
  reason: text("reason").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("suppression_idx").on(t.companyId, t.channel, sql`lower(${t.address})`)]);

export const leads = pgTable("leads", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  stage: text("stage").notNull().default("new"),
  valueUsd: numeric("value_usd", { precision: 12, scale: 2 }),
  notes: text("notes").notNull().default(""),
  externalRef: json<Record<string, string>>("external_ref").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("leads_company_idx").on(t.companyId, t.stage)]);

export const campaigns = pgTable("campaigns", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  channel: text("channel").notNull(), // email|social|ads
  status: text("status").notNull().default("draft"),
  config: json<Record<string, unknown>>("config").notNull().default({}),
  stats: json<Record<string, number>>("stats").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("campaigns_project_idx").on(t.projectId, t.updatedAt)]);

export const outboundMessages = pgTable("outbound_messages", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull(),
  channel: text("channel").notNull(),
  provider: text("provider").notNull(),
  recipient: text("recipient").notNull(),
  subject: text("subject"),
  body: text("body").notNull(),
  status: text("status").notNull(),
  externalId: text("external_id"),
  campaignId: text("campaign_id"),
  runId: text("run_id"),
  approvalId: text("approval_id"),
  idempotencyKey: text("idempotency_key"),
  error: text("error"),
  createdAt: createdAt(),
}, (t) => [index("outbound_company_created_idx").on(t.companyId, t.createdAt), uniqueIndex("outbound_idem_idx").on(t.idempotencyKey)]);

export const supportTickets = pgTable("support_tickets", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  externalId: text("external_id"),
  fromAddress: text("from_address").notNull(),
  subject: text("subject").notNull().default(""),
  status: text("status").notNull().default("open"),
  priority: text("priority").notNull().default("medium"),
  thread: json<unknown[]>("thread").notNull().default([]),
  draftReply: text("draft_reply"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("tickets_company_idx").on(t.companyId, t.status)]);

export const documents = pgTable("documents", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  content: text("content").notNull().default(""),
  format: text("format").notNull().default("markdown"),
  folder: text("folder").notNull().default("/"),
  kind: text("kind").notNull().default("document"),
  projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
  agentKinds: json<string[]>("agent_kinds").notNull().default([]),
  createdBy: json<Record<string, unknown>>("created_by").notNull(),
  version: integer("version").notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("documents_company_idx").on(t.companyId, t.folder), index("documents_playbook_idx").on(t.companyId, t.kind, t.projectId)]);

export const documentVersions = pgTable("document_versions", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  documentId: text("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull().default(""),
  format: text("format").notNull().default("markdown"),
  folder: text("folder").notNull().default("/"),
  kind: text("kind").notNull().default("document"),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  agentKinds: json<string[]>("agent_kinds").notNull().default([]),
  createdBy: json<Record<string, unknown>>("created_by").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("document_versions_document_version_idx").on(t.documentId, t.version), index("document_versions_company_idx").on(t.companyId, t.documentId, t.version)]);

export const financialSnapshots = pgTable("financial_snapshots", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull(),
  source: text("source").notNull(), // stripe|manual
  periodKey: text("period_key").notNull(),
  metrics: json<Record<string, number>>("metrics").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("fin_snap_idx").on(t.companyId, t.source, t.periodKey)]);

// ---------- Legal agreements, consent and privacy requests ----------

/**
 * Evidence of clickwrap acceptance. One row per document version a user accepted, keeping the
 * exact statement shown, the version, the timestamp, and the source (IP + user agent) so an
 * acceptance can be proven later. Never updated or deleted while the account exists.
 */
export const agreements = pgTable("agreements", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  document: text("document").notNull(), // terms|privacy|acceptable-use
  version: text("version").notNull(),
  statement: text("statement").notNull(),
  source: text("source").notNull().default("web"), // web|api|cli|migration
  ip: text("ip"),
  userAgent: text("user_agent"),
  acceptedAt: ts("accepted_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("agreements_user_doc_version_idx").on(t.userId, t.document, t.version), index("agreements_user_idx").on(t.userId, t.document, t.acceptedAt)]);

/**
 * A logged, verifiable record of an access/export/correction/deletion request, including requests
 * that arrive by email rather than through the app.
 */
export const privacyRequests = pgTable("privacy_requests", {
  id: id(),
  organizationId: text("organization_id"),
  userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
  email: text("email").notNull(),
  kind: text("kind").notNull(), // access|export|correction|deletion|objection|opt_out
  status: text("status").notNull().default("open"), // open|verified|fulfilled|refused
  details: text("details").notNull().default(""),
  resolutionNote: text("resolution_note"),
  verifiedAt: ts("verified_at"),
  fulfilledAt: ts("fulfilled_at"),
  /**
   * Where a long-running job got to (phase, tables completed, rows handled). Large tenants can outlive a
   * single request, so the export and the deletion write their checkpoint here and a retry resumes from it
   * instead of starting over or, worse, claiming success for work that never happened.
   */
  progress: json<Record<string, unknown>>("progress"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("privacy_requests_status_idx").on(t.status, t.createdAt), index("privacy_requests_user_idx").on(t.userId, t.createdAt)]);

/**
 * Consent evidence per channel and address. An outbound SMS requires a granted, unrevoked consent
 * record; an inbound STOP revokes it. Email consent is tracked the same way, with the suppression
 * list acting as the hard block.
 */
export const messagingConsents = pgTable("messaging_consents", {
  id: id(),
  organizationId: text("organization_id").notNull(),
  companyId: text("company_id").notNull(),
  channel: text("channel").notNull(), // sms|email
  address: text("address").notNull(),
  status: text("status").notNull(), // granted|revoked
  source: text("source").notNull(), // web|agent|inbound|import|api
  evidence: text("evidence").notNull().default(""),
  grantedAt: ts("granted_at"),
  revokedAt: ts("revoked_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("messaging_consents_address_idx").on(t.companyId, t.channel, sql`lower(${t.address})`), index("messaging_consents_status_idx").on(t.companyId, t.channel, t.status)]);
