/** SCAN-1: resolve BarcodeDetector — prefer ZXing ponyfill on Apple WebKit. */
export async function loadBarcodeDetector() {
  const apple =
    typeof navigator !== "undefined" &&
    ((navigator.vendor || "").includes("Apple") ||
      /iPad|iPhone|iPod/.test(navigator.userAgent || "") ||
      (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1));

  if (!apple && globalThis.BarcodeDetector) {
    try {
      const formats = await globalThis.BarcodeDetector.getSupportedFormats();
      if (Array.isArray(formats) && formats.length > 0) return globalThis.BarcodeDetector;
    } catch {
      /* native stub or incomplete — use ponyfill */
    }
  }

  const mod = await import("/vendor/barcode-detector.js");
  if (mod.ready) await mod.ready;
  if (!mod.BarcodeDetector) throw new Error("BarcodeDetector missing from ponyfill");
  return mod.BarcodeDetector;
}
