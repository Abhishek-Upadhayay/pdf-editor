import './pdf/pdfjs.js';
import { createStore } from './store.js';

export const store = createStore({
  sources: new Map(),
  pages: [],
  currentPageId: null,
});
