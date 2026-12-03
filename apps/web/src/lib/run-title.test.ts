import { describe, expect, it } from "vitest";
import { RUN_TITLE_MAX, runTitle } from "./run-title";

const steps = "Prepare the launch announcement for the new pricing page\n\n1. Read the pricing notes in the knowledge base.\n2. Draft an email to existing customers.\n3. Draft a short post for the changelog.";

describe("runTitle", () => {
  it("keeps a short instruction as written", () => {
    expect(runTitle("Draft a brief")).toBe("Draft a brief");
  });
  it("uses the first non-empty line of a multi-line instruction", () => {
    expect(runTitle(steps)).toBe("Prepare the launch announcement for the new pricing page");
    expect(runTitle("\n\n  Check the inbox  \nThen reply.")).toBe("Check the inbox");
  });
  it("drops a markdown heading marker", () => {
    expect(runTitle("## Weekly brief\nRead notes only.")).toBe("Weekly brief");
  });
  it("cuts a long single line at its first clause when one fits", () => {
    expect(runTitle("Prepare the launch kit for Friday: 1. Read the pricing notes. 2. Draft an email to existing customers. 3. Post it.")).toBe("Prepare the launch kit for Friday");
    expect(runTitle("Draft the investor update. Use the October numbers, the churn table and the two customer quotes from the call notes.")).toBe("Draft the investor update.");
    expect(runTitle("Prepare the launch kit for Friday: read the pricing notes, draft an email to existing customers and a changelog post")).toBe("Prepare the launch kit for Friday");
  });
  it("does not treat a step number as the end of a sentence", () => {
    expect(runTitle("Do these in order 1. read the pricing notes 2. draft an email to existing customers 3. post it to the changelog")).toBe("Do these in order 1. read the pricing notes 2. draft an email to existing…");
  });
  it("cuts a long line without clauses at a word and marks it", () => {
    const title = runTitle("Write a careful and thorough summary of every customer conversation from the last quarter including refunds and churn reasons");
    expect(title.endsWith("…")).toBe(true);
    expect(title.length).toBeLessThanOrEqual(RUN_TITLE_MAX);
    expect(title).toBe("Write a careful and thorough summary of every customer conversation from the…");
  });
  it("hard-cuts an unbroken token so it cannot widen the row", () => {
    const title = runTitle(`https://example.com/${"a".repeat(200)}`);
    expect(title.length).toBe(RUN_TITLE_MAX);
    expect(title.endsWith("…")).toBe(true);
  });
  it("returns empty for a missing instruction so callers keep their fallback", () => {
    expect(runTitle("")).toBe("");
    expect(runTitle(null)).toBe("");
    expect(runTitle(" \n ")).toBe("");
  });
});
