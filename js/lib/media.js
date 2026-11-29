/** Image validation, compression and preview helpers. */

export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml';
const MAX_INPUT_BYTES = 8 * 1024 * 1024;

export function validateImageFile(file) {
  if (!file) return 'Choose an image file.';
  if (!file.type.startsWith('image/')) return 'That file is not an image.';
  if (file.size > MAX_INPUT_BYTES) return 'Images must be 8 MB or smaller.';
  return '';
}

/**
 * Reads an image file and downsizes it on a canvas so local storage and
 * Supabase uploads stay small. Returns a data URL.
 */
export async function compressImage(file, { maxWidth = 1400, maxHeight = 1000, quality = 0.84 } = {}) {
  const error = validateImageFile(file);
  if (error) throw new Error(error);
  if (file.type === 'image/svg+xml') return readAsDataUrl(file);
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    const dataUrl = await readAsDataUrl(file);
    bitmap = await loadImage(dataUrl);
  }
  const ratio = Math.min(1, maxWidth / bitmap.width, maxHeight / bitmap.height);
  const width = Math.max(1, Math.round(bitmap.width * ratio));
  const height = Math.max(1, Math.round(bitmap.height * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  if (bitmap.close) bitmap.close();
  const type = supportsWebp() ? 'image/webp' : 'image/jpeg';
  return canvas.toDataURL(type, quality);
}

function supportsWebp() {
  try {
    return document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp');
  } catch {
    return false;
  }
}

export function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read that image.'));
    reader.readAsDataURL(file);
  });
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not load that image.'));
    image.src = src;
  });
}

export async function fileToAvatar(file) {
  return compressImage(file, { maxWidth: 400, maxHeight: 400, quality: 0.86 });
}
