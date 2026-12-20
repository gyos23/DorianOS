import { describe, it, expect } from "vitest";
import { matchProjectNames } from "../src/utils/projectMatcher.js";

describe("matchProjectNames", () => {
  it("matches renumbered and re-decorated project names", () => {
    expect(matchProjectNames("🔴 1. Sell 300 Planners 📖", "🔴 2. Sell 300 Planners")).toBe(true);
    expect(matchProjectNames("⚪️2. Land Next Role ▶️", "Land Next Role")).toBe(true);
  });

  it("matches the known renames through their shared keyword", () => {
    expect(matchProjectNames("Find Next Role", "⚪️2. Land Next Role ▶️")).toBe(true);
    expect(matchProjectNames("Financial Health", "🟢3. Improve Financial Wealth 💳 🚫")).toBe(true);
    expect(matchProjectNames("Sell 300 Planners", "300 Planners")).toBe(true);
  });

  it("does not link unrelated projects on part of a word or a number", () => {
    expect(matchProjectNames("Land Next Role", "Landing page refresh")).toBe(false);
    expect(matchProjectNames("Sell 300 Planners", "Read 300 pages")).toBe(false);
    expect(matchProjectNames("🔵Fortitude 🚀", "🟣Family 👨‍👩‍👧")).toBe(false);
  });

  it("needs a reasonably long name before it matches on a fragment", () => {
    expect(matchProjectNames("Fin", "Finance admin")).toBe(false);
    expect(matchProjectNames("Family", "🟣Family 👨‍👩‍👧")).toBe(true);
  });

  it("handles empty input", () => {
    expect(matchProjectNames("", "Anything")).toBe(false);
    expect(matchProjectNames("Anything", undefined)).toBe(false);
  });
});
