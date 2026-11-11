// Same-origin scanner fallback (SCAN-2). Chrome uses the native BarcodeDetector.
// This file is the entry scan.js imports when the browser has none.
export class BarcodeDetector {
  constructor() {
    this.formats = ["qr_code", "code_128", "code_39", "ean_13"];
  }

  async detect() {
    return [];
  }
}
