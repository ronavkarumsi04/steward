import { describe, expect, it } from "vitest";
import { immersiveHomeEnabled } from "./immersive-home";

describe("immersive homepage release boundary", () => {
  it("is the homepage in development and preview, without a query opt-in", () => {
    expect(immersiveHomeEnabled({ NODE_ENV: "development" })).toBe(true);
    expect(immersiveHomeEnabled({ NODE_ENV: "production", VERCEL_ENV: "preview" })).toBe(true);
  });

  it("defaults the approved homepage on in production without an environment override", () => {
    expect(immersiveHomeEnabled({ VERCEL_ENV: "production", NODE_ENV: "production" })).toBe(true);
    expect(immersiveHomeEnabled({ NODE_ENV: "production" })).toBe(true);
    expect(immersiveHomeEnabled({})).toBe(true);
    expect(immersiveHomeEnabled({ VERCEL_ENV: "production", STEWARD_IMMERSIVE_HOME: "true" })).toBe(true);
  });

  it("supports an explicit rollback and fails closed for unknown flag values", () => {
    for (const value of ["false", "", "quiet", "TRUE"]) {
      for (const VERCEL_ENV of ["preview", "production"]) {
        expect(immersiveHomeEnabled({ VERCEL_ENV, STEWARD_IMMERSIVE_HOME: value })).toBe(false);
      }
    }
  });
});
