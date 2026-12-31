/** An error whose message is safe and useful to show to the user as-is. */
export class UserFacingError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'UserFacingError';
  }
}

const PDF_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

/** Largest PDF the editor opens. */
export const MAX_PDF_BYTES = 300 * 1024 * 1024;

/**
 * Refuses a file too large to edit, before anything reads it: a PDF is held
 * several times over in memory (its bytes, two parsed copies, the
 * rendering worker's), and a tab that runs out of memory loses every
 * unsaved edit.
 * @param {{ name: string, size: number }} file
 */
export function assertNotTooLarge(file) {
  if (file.size > MAX_PDF_BYTES) {
    throw new UserFacingError(`“${file.name}” is too large to edit here (over ${MAX_PDF_BYTES / 1024 / 1024} MB).`);
  }
}

/**
 * True if the "%PDF-" header appears in the first 1 KB. The PDF spec, and
 * real-world files, allow some junk before the header.
 * @param {Uint8Array} bytes
 */
export function looksLikePdf(bytes) {
  const last = Math.min(bytes.length - PDF_HEADER.length, 1024);
  for (let i = 0; i <= last; i++) {
    let match = true;
    for (let j = 0; j < PDF_HEADER.length; j++) {
      if (bytes[i + j] !== PDF_HEADER[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

const encryptedMessage = (fileName) =>
  `“${fileName}” is password-protected or encrypted. Remove the protection in another app, then open it here.`;

/**
 * pdf-lib can't write encrypted documents back out: the copied streams would
 * stay encrypted without the key. The loader opens files with
 * `ignoreEncryption: true` and checks here, because pdf-lib's own
 * EncryptedPDFError can't be told apart from other errors (its ES5 build
 * turns every error class into a plain Error).
 * @param {{ isEncrypted: boolean }} pdflibDoc
 * @param {string} fileName
 */
export function assertNotEncrypted(pdflibDoc, fileName) {
  if (pdflibDoc.isEncrypted) throw new UserFacingError(encryptedMessage(fileName));
}

/**
 * Maps errors from PDF.js and pdf-lib to messages for the user. PDF.js sets
 * explicit `name`s on its exceptions, so these survive minification.
 * @param {unknown} error
 * @param {string} fileName
 */
export function describeLoadError(error, fileName) {
  if (error instanceof UserFacingError) return error;
  if (error?.name === 'PasswordException') {
    return new UserFacingError(encryptedMessage(fileName), { cause: error });
  }
  if (error?.name === 'InvalidPDFException') {
    return new UserFacingError(`“${fileName}” is damaged or isn't a valid PDF.`, { cause: error });
  }
  return new UserFacingError(`Couldn't open “${fileName}”. The file may be damaged.`, { cause: error });
}
