import { Children, isValidElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import ErrorPage from "./error";

vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useEffect: vi.fn(),
}));

function retryButton(node: ReactNode): (() => void) | undefined {
  if (!isValidElement<{ children: ReactNode; onClick?: () => void }>(node)) return;
  if (node.type === "button" && node.props.children === "Try again") return node.props.onClick;
  return Children.toArray(node.props.children).map(retryButton).find(Boolean);
}

it("refetches the failed server render instead of just resetting the error boundary", () => {
  const retry = vi.fn();
  const reset = vi.fn();
  const props = { error: new Error("Temporary API failure"), retry, reset };
  const tryAgain = retryButton(ErrorPage(props));
  expect(tryAgain).toBeDefined();
  tryAgain?.();
  expect(retry).toHaveBeenCalledOnce();
  expect(reset).not.toHaveBeenCalled();
});
