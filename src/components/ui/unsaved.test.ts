import { describe, expect, it } from "vitest";
import { linkLeaves } from "./unsaved";

describe("linkLeaves", () => {
  const here = "http://127.0.0.1:3000/forecast?tab=forecast";
  it("tells another page from another tab and from staying put", () => {
    expect(linkLeaves("/fire", here)).toBe("page");
    expect(linkLeaves("https://example.com/", here)).toBe("page");
    expect(linkLeaves("/forecast?tab=scenarios", here)).toBe("tab");
    expect(linkLeaves("/forecast", here)).toBe("tab");
    expect(linkLeaves("#drivers", here)).toBeNull();
    expect(linkLeaves("/forecast?tab=forecast&x=1", here)).toBeNull();
  });
});
