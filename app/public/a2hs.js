(() => {
  const block = document.querySelector("[data-a2hs]");
  if (!block) return;
  const standalone = window.matchMedia("(display-mode: standalone)").matches
    || ("standalone" in navigator && navigator.standalone === true);
  if (standalone) {
    block.remove();
    return;
  }
  // UX-126 / UX-86: only for signed-in visitors, platform-specific copy.
  if (!block.hasAttribute("data-a2hs-signed-in")) {
    block.remove();
    return;
  }
  const ua = navigator.userAgent || "";
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(ua);
  const iosCopy = block.querySelector("[data-a2hs-ios]");
  const androidCopy = block.querySelector("[data-a2hs-android]");
  if (ios && iosCopy) iosCopy.hidden = false;
  else if (android && androidCopy) androidCopy.hidden = false;
  else block.remove();
})();
