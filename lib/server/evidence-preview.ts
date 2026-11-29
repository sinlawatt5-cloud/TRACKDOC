import { imageSize } from "image-size";

const previewEdge = 320;
// Bound decoded memory in the Worker. Large originals can still be opened directly.
const maxPreviewPixels = 16_000_000;

export const evidencePreviewKey = (objectKey: string) => objectKey + ".preview-v1.webp";

export async function makeEvidencePreview(bytes: Uint8Array, format: "webp" | "jpeg" = "webp") {
  const { width, height, orientation = 1 } = imageSize(bytes);
  if (!width || !height || width * height > maxPreviewPixels) return;

  const { PhotonImage, resize, SamplingFilter } = await import("@cf-wasm/photon/workerd");
  const scale = Math.min(1, previewEdge / Math.max(width, height));
  const source = PhotonImage.new_from_byteslice(bytes);
  try {
    const thumbnail = resize(
      source,
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
      SamplingFilter.Triangle,
    );
    try {
      if (orientation < 2 || orientation > 8) return format === "jpeg" ? thumbnail.get_bytes_jpeg(80) : thumbnail.get_bytes_webp();

      // Apply EXIF orientation to the reduced image. The original is never rewritten.
      const w = thumbnail.get_width();
      const h = thumbnail.get_height();
      const transpose = orientation >= 5;
      const flipX = orientation === 2 || orientation === 3 || orientation === 7 || orientation === 8;
      const flipY = orientation === 3 || orientation === 4 || orientation === 6 || orientation === 7;
      const targetWidth = transpose ? h : w;
      const sourcePixels = thumbnail.get_raw_pixels();
      const pixels = new Uint8Array(sourcePixels.length);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const ox = flipX ? w - 1 - x : x;
          const oy = flipY ? h - 1 - y : y;
          const from = (y * w + x) * 4;
          const to = (transpose ? ox * targetWidth + oy : oy * targetWidth + ox) * 4;
          pixels.set(sourcePixels.subarray(from, from + 4), to);
        }
      }
      const oriented = new PhotonImage(pixels, targetWidth, transpose ? w : h);
      try { return format === "jpeg" ? oriented.get_bytes_jpeg(80) : oriented.get_bytes_webp(); }
      finally { oriented.free(); }
    } finally { thumbnail.free(); }
  } finally { source.free(); }
}
