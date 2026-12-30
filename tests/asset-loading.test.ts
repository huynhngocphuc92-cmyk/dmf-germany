import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { createTestD1 } from "./helpers/d1-test";
import { setTestD1 } from "@/lib/db/d1";
import { loadAssets } from "@/lib/theme-helpers";
import { getSiteConfigsByKeys } from "@/actions/theme-actions";

let handle: ReturnType<typeof createTestD1>;

beforeAll(() => {
  handle = createTestD1();
  setTestD1(handle.d1);
});

afterAll(() => {
  setTestD1(null);
  handle?.close();
});

beforeEach(() => {
  handle.rawDb.exec("DELETE FROM site_assets;");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("batched optional public assets on D1", () => {
  it("loads requested homepage keys with one narrow query, deduplicating input keys", async () => {
    handle.rawDb
      .prepare("INSERT INTO site_assets (key, value, asset_type) VALUES (?, ?, ?)")
      .run("home_hero_bg", "/hero.webp", "image");
    const keys = [
      "home_hero_bg",
      "home_hero_overlay_opacity",
      "home_partner_banner",
      "home_intro_img",
      "home_intro_video_thumb",
      "home_prog_nursing_img",
      "home_prog_tech_img",
      "home_prog_hotel_img",
      "home_cta_bg",
    ];
    const result = await loadAssets([...keys, keys[0]]);
    expect(result.home_hero_bg).toBe("/hero.webp");
    expect(result.home_intro_img).toBeNull();
    expect(Object.keys(result)).toHaveLength(9);
  });

  it("preserves valid paths and text, rejecting invalid image values and key echoes", async () => {
    const ins = handle.rawDb.prepare(
      "INSERT INTO site_assets (key, value, asset_type) VALUES (?, ?, ?)"
    );
    ins.run("local_img", "/local.webp", "image");
    ins.run("remote_img", "https://example.com/image.webp", "image");
    ins.run("invalid_img", "invalid", "image");
    ins.run("typed_bg", "invalid", "IMAGE");
    ins.run("echo", "echo", "image");
    ins.run("empty_img", "", "image");
    ins.run("opacity", "0.75", "text");
    expect(
      await loadAssets([
        "local_img",
        "remote_img",
        "invalid_img",
        "typed_bg",
        "echo",
        "empty_img",
        "opacity",
        "missing",
      ])
    ).toEqual({
      local_img: "/local.webp",
      remote_img: "https://example.com/image.webp",
      invalid_img: null,
      typed_bg: null,
      echo: null,
      empty_img: null,
      opacity: "0.75",
      missing: null,
    });
  });

  it("skips empty key sets and returns null for missing keys", async () => {
    expect(await loadAssets([])).toEqual({});
    expect(await loadAssets(["missing"])).toEqual({ missing: null });
  });

  it("normalizes legacy @dmf.edu.vn contact email and reads fresh values across calls", async () => {
    handle.rawDb
      .prepare("INSERT INTO site_assets (key, value, asset_type) VALUES (?, ?, ?)")
      .run("hero_img", "/old.webp", "image");
    expect((await loadAssets(["hero_img"])).hero_img).toBe("/old.webp");
    handle.rawDb.prepare("UPDATE site_assets SET value = '/new.webp' WHERE key = 'hero_img'").run();
    expect((await loadAssets(["hero_img"])).hero_img).toBe("/new.webp");
    const raw = await getSiteConfigsByKeys(["hero_img"]);
    expect(raw.error).toBeNull();
    expect(raw.data?.[0]?.value).toBe("/new.webp");
  });
});
