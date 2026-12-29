import { UserFacingError } from '../pdf/validate.js';

const MAX_FILE_BYTES = 25 * 1024 * 1024;
// Plenty for a signature, and keeps the downloaded PDF small.
const MAX_DIMENSION = 2000;

/**
 * Turns an image file into a PNG that pdf-lib can embed. Going through a
 * canvas means any format the browser can read works (PNG, JPEG, WebP,
 * GIF, ...), and JPEG photos taken on a phone keep their upright
 * orientation (the browser applies the EXIF rotation; pdf-lib would not).
 *
 * @param {File} file
 * @param {string} id
 * @returns {Promise<{ id: string, name: string, bytes: Uint8Array, url: string, width: number, height: number }>}
 */
export async function loadImageFile(file, id) {
  if (file.size > MAX_FILE_BYTES) {
    throw new UserFacingError(`“${file.name}” is too large for a signature image (over 25 MB).`);
  }

  const sourceUrl = URL.createObjectURL(file);
  let img;
  try {
    img = new Image();
    img.src = sourceUrl;
    await img.decode();
  } catch (error) {
    throw new UserFacingError(`“${file.name}” isn't an image this browser can read.`, { cause: error });
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
  if (!img.naturalWidth || !img.naturalHeight) {
    throw new UserFacingError(`“${file.name}” has no image content.`);
  }

  const scale = Math.min(1, MAX_DIMENSION / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(img, 0, 0, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new UserFacingError(`Couldn't process “${file.name}”.`);

  return {
    id,
    name: file.name,
    bytes: new Uint8Array(await blob.arrayBuffer()),
    url: URL.createObjectURL(blob),
    width,
    height,
  };
}
