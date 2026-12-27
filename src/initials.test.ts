import { describe, expect, it } from "vitest";
import { initials } from "./App";

describe("header avatar initials", () => {
  it("uses the first letters of the first two names", () => {
    expect(initials("Ravi Kumar Sharma", "ravi@example.com")).toBe("RK");
  });

  it("uses one letter for a single name", () => {
    expect(initials("  ravi ", "ravi@example.com")).toBe("R");
  });

  it("falls back to the email's first letter when there is no name", () => {
    expect(initials(undefined, "test@gmail.com")).toBe("T");
    expect(initials("   ", "admin@example.com")).toBe("A");
  });
});
