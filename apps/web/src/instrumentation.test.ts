import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "./lib/api";
import { onRequestError } from "./instrumentation";

const request = {
  path: "/app/c/example-company/settings?invite=fixture-token",
  method: "GET",
  headers: { cookie: "steward_session=fixture-cookie", authorization: "Bearer fixture-token" },
};
const context = {
  routerKind: "App Router",
  routePath: "/app/c/[companyId]/settings/page",
  routeType: "render",
  renderSource: "react-server-components",
  revalidateReason: undefined,
} as const;

afterEach(() => vi.restoreAllMocks());

it("logs the same digest as the error screen, with the safe error message and stack frames", async () => {
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  const error = Object.assign(new TypeError("Cannot read properties of null (reading 'models')"), {
    digest: "2522678778@E123",
    stack: "TypeError: Cannot read properties of null (reading 'models')\n    at render (.next/server/chunks/ssr/_abc123._.js:1:42)",
  });
  await onRequestError(error, request, context);
  expect(stderr).toHaveBeenCalledOnce();
  expect(JSON.parse(stderr.mock.calls[0]![0])).toEqual({
    event: "workspace_render_error",
    route: context.routePath,
    digest: "2522678778@E123",
    message: error.message,
    stack: "TypeError: Cannot read properties of null (reading 'models')\n    at .next/server/chunks/ssr/_abc123._.js:1:42",
  });
});

it("does not copy API error messages, arbitrary stack data or request details into the log", async () => {
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  const error = Object.assign(new ApiError(503, "fixture-token", "Fixture Person (fixture@example.invalid)", { token: "fixture-body" }), {
    digest: "223113438",
    stack: "ApiError: Fixture Person (fixture@example.invalid)\n    at Fixture Person (https://example.invalid/?token=fixture-secret)\n    at render (/var/task/apps/web/.next/server/chunks/ssr/_abc123._.js:1:42)",
  });
  await onRequestError(error, request, { ...context, routePath: "/app/(shell)/page" });
  expect(stderr).toHaveBeenCalledOnce();
  const line = stderr.mock.calls[0]![0] as string;
  expect(line).not.toMatch(/fixture|Fixture|example|\/var\/task/);
  expect(JSON.parse(line)).toMatchObject({
    digest: "223113438",
    message: "API request failed (HTTP 503); response message redacted",
    stack: "ApiError: API request failed (HTTP 503); response message redacted\n    at [frame redacted]\n    at .next/server/chunks/ssr/_abc123._.js:1:42",
  });
});

it("redacts unknown messages and rejects uncontrolled digest values", async () => {
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  const error = Object.assign(new Error("Fixture Person's notes"), { digest: "fixture-secret" });
  await onRequestError(error, request, context);
  const line = stderr.mock.calls[0]![0] as string;
  expect(line).not.toMatch(/Fixture|fixture-secret/);
  expect(JSON.parse(line)).toMatchObject({ digest: null, message: "[message redacted]" });
});

it("ignores public renders and non-render workspace errors", async () => {
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  const error = new Error("fetch failed");
  await onRequestError(error, request, { ...context, routePath: "/pricing/page" });
  await onRequestError(error, request, { ...context, routeType: "action" });
  expect(stderr).not.toHaveBeenCalled();
});
