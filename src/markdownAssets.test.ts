import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { githubImageResolver, localImageResolver, relativeTarget } from "./markdownAssets";

describe("relativeTarget", () => {
  it("keeps relative paths, decodes, drops query/fragment", () => {
    expect(relativeTarget("images/a%20b.png?x=1#y")).toBe("images/a b.png");
    expect(relativeTarget("./img.png|300")).toBe("./img.png");
  });
  it("ignores URLs and anchors", () => {
    for (const s of ["https://x/a.png", "app://abc/a.png", "data:image/png;base64,", "//cdn/a.png", "#h", "", null]) {
      expect(relativeTarget(s)).toBeNull();
    }
  });
});

describe("localImageResolver", () => {
  it("resolves existing files beside the markdown, skips missing ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "assets-"));
    mkdirSync(join(dir, "images"));
    writeFileSync(join(dir, "images", "shot 1.png"), "");
    const r = localImageResolver(dir, "app://id/");
    expect(r("images/shot 1.png")).toBe("app://id/" + encodeURI(join(dir, "images", "shot 1.png").replace(/^\/+/, "")));
    expect(r("images/missing.png")).toBeNull();
  });
});

describe("githubImageResolver", () => {
  it("builds raw URLs at the commit", () => {
    const r = githubImageResolver("https://github.com/o/r.git", "abc", "skills/foo")!;
    expect(r("images/a.png")).toBe("https://raw.githubusercontent.com/o/r/abc/skills/foo/images/a.png");
    expect(r("../shared/b.png")).toBe("https://raw.githubusercontent.com/o/r/abc/skills/shared/b.png");
    expect(githubImageResolver("https://gitlab.com/o/r", "abc", "")).toBeNull();
  });
});
