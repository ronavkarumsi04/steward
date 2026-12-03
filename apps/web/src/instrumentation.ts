import type { Instrumentation } from "next";

const safeMessages = new Set([
  "fetch failed",
  "The operation was aborted.",
  "The operation was aborted due to timeout",
  "The destination stream closed early.",
  "Cannot read properties of null (reading 'models')",
  "Cannot read properties of null (reading 'policy')",
  "Cannot read properties of null (reading 'company')",
  "Cannot read properties of null (reading 'companies')",
  "Cannot read properties of undefined (reading 'requirements')",
]);
const safeNames = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError", "AbortError", "TimeoutError"]);
const bundleFrame = /(?:^|[ (/])(\.next\/server\/(?:chunks\/ssr|app)\/[\w./()[\]-]+:\d+:\d+)\)?$/;

function describe(error: unknown) {
  if (!(error instanceof Error)) return { message: "[message redacted]", stack: null };
  const apiStatus = "status" in error && typeof error.status === "number" &&
    Number.isInteger(error.status) && error.status >= 100 && error.status <= 599 && "code" in error
    ? error.status : null;
  // Free-form messages and stack headers can include API payloads or user input.
  const message = apiStatus !== null ? `API request failed (HTTP ${apiStatus}); response message redacted`
    : safeMessages.has(error.message) ? error.message : "[message redacted]";
  const name = apiStatus !== null ? "ApiError" : safeNames.has(error.name) ? error.name : "Error";
  const frames = error.stack?.split("\n").filter((line) => /^\s+at /.test(line)).map((line) => {
    const location = line.match(bundleFrame)?.[1];
    return `    at ${location ?? "[frame redacted]"}`;
  });
  return { message, stack: frames ? [`${name}: ${message}`, ...frames].join("\n") : null };
}

export const onRequestError: Instrumentation.onRequestError = (error, _request, context) => {
  const { routerKind, routeType, routePath } = context;
  if (routerKind !== "App Router" || routeType !== "render" || (routePath !== "/app" && !routePath.startsWith("/app/"))) return;

  const digest = typeof error === "object" && error !== null && "digest" in error &&
    typeof error.digest === "string" && /^\d{1,10}(?:@E\d+)?$/.test(error.digest)
    ? error.digest : null;
  console.error(JSON.stringify({ event: "workspace_render_error", route: routePath, digest, ...describe(error) }));
};
