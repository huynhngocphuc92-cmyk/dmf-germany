import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { isOptimizablePublicImage } from "@/lib/images/optimization";
import { AssetImageWithDebug } from "@/components/ui/AssetImageWithDebug";
import { Logo } from "@/components/Logo";

const image = "https://media.dmf-talents.de/uploads/theme/photo.jpg";
const legacyImage = "https://media.dmf-talents.de/legacy/images/theme/photo.jpg";

it("optimizes public R2 raster images and local public files", () => {
  expect(isOptimizablePublicImage(image)).toBe(true);
  expect(isOptimizablePublicImage(legacyImage)).toBe(true);
  expect(isOptimizablePublicImage("/images/logo.png")).toBe(true);
});

it("keeps signed/private/unknown image URLs outside the shared optimizer", () => {
  for (const value of [
    image + "?token=not-a-real-token",
    "/api/portal/storage?path=portal/u1/doc.jpg&exp=9999&sig=abc",
    "https://media.dmf-talents.de/private/photo.jpg",
    "https://fixture.supabase.co/storage/v1/object/public/images/photo.jpg",
    "https://unknown.example.invalid/photo.jpg",
    "http://media.dmf-talents.de/uploads/theme/photo.jpg",
    "//media.dmf-talents.de/uploads/theme/photo.jpg",
    "/api/portal/asset.jpg",
    "/portal/private.jpg",
    "/images/../api/private.jpg",
    "/images/photo.jpg?token=fixture",
    "blob:fixture",
    "/images/animation.gif",
    "/images/logo.svg",
  ])
    expect(isOptimizablePublicImage(value), value).toBe(false);
});

it("renders responsive optimized public service images while retaining direct signed sources", () => {
  const publicHtml = renderToStaticMarkup(
    <AssetImageWithDebug src={image} configKey="test" alt="Public service" fill />
  );
  expect(publicHtml).toContain("/_next/image?");
  expect(publicHtml).toContain("srcSet=");
  const privateHtml = renderToStaticMarkup(
    <AssetImageWithDebug
      src={image + "?token=fixture"}
      configKey="test"
      alt="Private preview"
      fill
    />
  );
  expect(privateHtml).not.toContain("/_next/image?");
});

it("serves the public header logo at responsive sizes instead of its multi-megapixel original", () => {
  expect(renderToStaticMarkup(<Logo logoUrl={image} />)).toContain("/_next/image?");
});
