import { describe, expect, it } from "vitest";
import { parseGitPorcelain } from "../src/core/utils";

describe("parseGitPorcelain", () => {
  it("parses modified, added, and untracked entries", () => {
    const out = " M src/a.ts\nA  src/b.ts\n?? src/c.ts\n";
    expect(parseGitPorcelain(out)).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
  });

  it("keeps the destination path for rename and copy entries", () => {
    const out = "R  old/name.ts -> new/name.ts\nC  base.ts -> copy.ts\n";
    expect(parseGitPorcelain(out)).toEqual(["new/name.ts", "copy.ts"]);
  });

  it("unquotes paths with spaces or special characters", () => {
    const out = ' M "src/with space.ts"\n';
    expect(parseGitPorcelain(out)).toEqual(["src/with space.ts"]);
  });

  it("ignores blank and too-short lines", () => {
    expect(parseGitPorcelain("\n  \n M ok.ts\n")).toEqual(["ok.ts"]);
  });
});
