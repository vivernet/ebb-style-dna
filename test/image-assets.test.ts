import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { normalizeProviderPng, validateRaster } from "../src/image-assets.js";

/** Создаёт синтетический PNG с прозрачным полем и сглаженным краем силуэта. */
const makeTransparentPng = async (): Promise<Buffer> => {
  const width = 8;
  const height = 8;
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 2; y < 6; y += 1) {
    for (let x = 2; x < 6; x += 1) {
      const offset = (y * width + x) * 4;
      pixels[offset] = 220;
      pixels[offset + 1] = 100;
      pixels[offset + 2] = 40;
      pixels[offset + 3] = x === 2 || x === 5 || y === 2 || y === 5 ? 128 : 255;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
};

describe("валидация растрового профиля", () => {
  it("принимает статичный прозрачный PNG с точными размером и углами", async () => {
    const png = await makeTransparentPng();
    const metrics = await validateRaster(png, { format: "PNG", width: 8, height: 8, alpha: true });
    expect(metrics.cornerAlpha).toEqual([0, 0, 0, 0]);
    expect(metrics.alphaBounds).toEqual({ left: 2, top: 2, right: 5, bottom: 5 });
    expect(metrics.transparentPixels).toBeGreaterThan(0);
  });

  it("сохраняет исходник и точно переносит alpha при lossless PNG→WebP", async () => {
    const source = await makeTransparentPng();
    const normalized = await normalizeProviderPng(source, { format: "WebP", width: 8, height: 8, alpha: true });
    expect(normalized.sourceBytes).toEqual(source);
    expect(normalized.transformation).toContain("encode:webp-lossless-alpha");
    expect(normalized.alphaMismatchPixels).toBe(0);
    expect(normalized.alphaBoundsDeltaPx).toBe(0);
    expect(normalized.accepted.metrics.format).toBe("webp");
  });

  it("сохраняет исходные байты, когда PNG уже соответствует профилю", async () => {
    const source = await makeTransparentPng();
    const normalized = await normalizeProviderPng(source, { format: "PNG", width: 8, height: 8, alpha: true });
    expect(normalized.accepted.bytes).toEqual(source);
    expect(normalized.transformation).toBe("identity");
  });

  it("сохраняет пропорции силуэта при размещении на холсте точного размера", async () => {
    const width = 4;
    const height = 8;
    const pixels = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 1; x < 3; x += 1) {
        const offset = (y * width + x) * 4;
        pixels[offset] = 180;
        pixels[offset + 1] = 90;
        pixels[offset + 2] = 30;
        pixels[offset + 3] = 255;
      }
    }
    const source = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
    const normalized = await normalizeProviderPng(source, { format: "PNG", width: 8, height: 8, alpha: true });
    const bounds = normalized.accepted.metrics.alphaBounds;
    expect(normalized.accepted.metrics.width).toBe(8);
    expect(normalized.accepted.metrics.height).toBe(8);
    expect(bounds).not.toBeNull();
    expect(bounds!.right - bounds!.left + 1).toBe(2);
    expect(normalized.transformation).toContain("resize-contain:4x8->8x8");
  });

  it("отклоняет профиль прозрачности без прозрачных углов и неверный размер", async () => {
    const opaque = await sharp({
      create: { width: 8, height: 8, channels: 4, background: { r: 50, g: 60, b: 70, alpha: 1 } },
    }).png().toBuffer();
    await expect(validateRaster(opaque, { format: "PNG", width: 8, height: 8, alpha: true })).rejects.toThrow("прозрачные углы");
    await expect(validateRaster(opaque, { format: "PNG", width: 7, height: 8, alpha: false })).rejects.toThrow("Размер изображения");
  });
});
