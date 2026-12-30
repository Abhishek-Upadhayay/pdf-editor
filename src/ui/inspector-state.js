import { updateDocumentInfo } from './inspector.js';

/**
 * Keeps the inspector in step with the editor: the document details, and
 * on small screens whether it shows at all (only while something needs it).
 */
export function createInspectorUpdater({ currentPage, selectedAnnotation }) {
  const inspector = document.getElementById('inspector');
  const hint = document.getElementById('selection-hint');

  return function updateInspector(state) {
    const page = currentPage(state);
    updateDocumentInfo(state, page);
    const annotation = selectedAnnotation(state);
    inspector.classList.toggle('is-active', Boolean(annotation) || state.editingText);
    if (!annotation) {
      hint.textContent = '';
    } else if (annotation.replaces) {
      hint.textContent = annotation.replaces.image
        ? 'Replaces text read from an image. The old words are painted out of the picture.'
        : 'Replaces text that was in the PDF. The original is removed from the file.';
    } else if (annotation.type === 'text') {
      hint.textContent = 'Double-click the text to edit it. Drag to move.';
    } else {
      hint.textContent = 'Drag to move. Drag the corner, or press + and −, to resize.';
    }
  };
}
