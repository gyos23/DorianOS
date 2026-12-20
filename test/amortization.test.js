import { describe, it, expect } from "vitest";
import { computeAmortization } from "../src/utils/amortization.js";

const debts = [
  { id: "a", name: "Card A", balance: 1000, apr: 24, minPayment: 25 },
  { id: "b", name: "Card B", balance: 3000, apr: 12, minPayment: 60 },
];

describe("computeAmortization", () => {
  it("pays everything off with an extra payment", () => {
    const r = computeAmortization(debts, "avalanche", 200);
    expect(r.neverPaidOff).toBe(false);
    expect(r.accounts.every((a) => a.remaining <= 0.005)).toBe(true);
  });

  it("finishes sooner with more extra money", () => {
    const slow = computeAmortization(debts, "avalanche", 50);
    const fast = computeAmortization(debts, "avalanche", 500);
    expect(fast.schedule.length).toBeLessThan(slow.schedule.length);
  });

  it("avalanche costs no more interest than snowball", () => {
    const interest = (r) => r.accounts.reduce((s, a) => s + a.totalInterest, 0);
    expect(interest(computeAmortization(debts, "avalanche", 100))).toBeLessThanOrEqual(
      interest(computeAmortization(debts, "snowball", 100)) + 0.01
    );
  });
});
