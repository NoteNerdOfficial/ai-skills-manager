import { existsSync } from "fs";
import { isAbsolute, resolve } from "path";

const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;
export const isImageFile = (path: string) => IMAGE_EXT.test(path);
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** A link target written relative to the markdown file (no scheme, not protocol-relative),
 *  with any #fragment / ?query dropped and percent-escapes decoded. Null when it isn't one. */
export function relativeTarget(raw: string | null): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s || HAS_SCHEME.test(s) || s.startsWith("//") || s.startsWith("#")) return null;
  const clean = s.split(/[?#|]/)[0];
  try {
    return decodeURIComponent(clean);
  } catch {
    return clean;
  }
}

/** Resolver for a markdown file on disk: an image path relative to `baseDir` becomes a URL
 *  Obsidian can load (its resource prefix + absolute path), if the file exists. */
export function localImageResolver(baseDir: string, resourcePrefix: string): (rel: string) => string | null {
  return (rel) => {
    const abs = isAbsolute(rel) ? rel : resolve(baseDir, rel);
    if (!existsSync(abs)) return null;
    return resourcePrefix + encodeURI(abs.replace(/\\/g, "/").replace(/^\/+/, ""));
  };
}

/** Resolver for a markdown file in a GitHub repo not on disk (a Discover preview): an image path
 *  relative to `dirInRepo` becomes its raw.githubusercontent.com URL at `commit`. */
export function githubImageResolver(repoUrl: string, commit: string, dirInRepo: string): ((rel: string) => string | null) | null {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(repoUrl);
  if (!m || !commit) return null;
  const base = `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${commit}/${dirInRepo ? dirInRepo.replace(/\/+$/, "") + "/" : ""}`;
  return (rel) => {
    try {
      return new URL(rel.replace(/^\/+/, ""), base).href;
    } catch {
      return null;
    }
  };
}

/** Obsidian's renderer resolves image links against the vault, so a README or SKILL.md outside it
 *  shows broken images. After rendering, point each relative <img> and unresolved image embed
 *  (`![](images/x.png)`, `![[x.png]]`) at the file next to the markdown instead. */
export function fixRelativeImages(el: HTMLElement, resolveImage: (rel: string) => string | null): void {
  el.querySelectorAll("img").forEach((img) => {
    if (img.closest(".internal-embed")) return;
    const rel = relativeTarget(img.getAttribute("src"));
    if (!rel) return;
    const url = resolveImage(rel);
    if (url) img.setAttribute("src", url);
  });
  el.querySelectorAll<HTMLElement>(".internal-embed[src]").forEach((embed) => {
    const rel = relativeTarget(embed.getAttribute("src"));
    if (!rel || !IMAGE_EXT.test(rel)) return;
    const url = resolveImage(rel);
    if (!url) return;
    const alt = embed.getAttribute("alt") ?? "";
    const width = embed.getAttribute("width");
    embed.empty();
    embed.removeClass("file-embed", "mod-empty-attachment", "is-unresolved");
    embed.addClass("media-embed", "image-embed", "is-loaded");
    const img = embed.createEl("img", { attr: { src: url, alt } });
    if (width) img.setAttribute("width", width);
  });
}
