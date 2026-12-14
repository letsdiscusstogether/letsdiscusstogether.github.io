/* ============================================================
   image-util.js — client-side image compression before upload
   ============================================================ */
window.ImageUtil = {
  async compress(file, opts = {}) {
    const maxDim = opts.maxDim || 1200;
    const quality = opts.quality || 0.75;
    const preferWebP = opts.preferWebP !== false;

    if (!file.type.startsWith("image/")) {
      throw new Error("Not an image");
    }

    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      bitmap = await loadViaImg(file);
    }

    let { width, height } = bitmap;
    if (width > maxDim || height > maxDim) {
      const scale = maxDim / Math.max(width, height);
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, width, height);

    const tryTypes = preferWebP
      ? ["image/webp", "image/jpeg"]
      : ["image/jpeg"];

    let blob = null, type = "image/jpeg";
    for (const t of tryTypes) {
      blob = await new Promise(res => canvas.toBlob(res, t, quality));
      if (blob) { type = t; break; }
    }
    if (!blob) {
      return { blob: file, ext: file.name.split(".").pop() || "jpg", type: file.type };
    }

    const ext = type === "image/webp" ? "webp" : "jpg";
    return { blob, ext, type };
  }
};

function loadViaImg(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}
