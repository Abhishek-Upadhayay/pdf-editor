import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNull,
  PDFRef,
  PDFStream,
  PDFString,
} from 'pdf-lib';

/**
 * Keeps pages that are not part of the output out of the output file.
 *
 * pdf-lib's copyPages() follows every reference on a page. Links (/Dest,
 * /A /D), annotation back-references (/P) and similar entries point at other
 * pages, so copying one page can also copy pages the user deleted: their
 * content streams, images and annotations would end up in the downloaded
 * file, invisible but present.
 *
 * The fix has three parts:
 * 1. tagSourcePages() marks every source page with its origin before copying.
 * 2. rewireStrayPageReferences() points references to such stray page copies
 *    at the matching output page, or at null if that page was not exported.
 *    Internal links between exported pages keep working.
 * 3. removeUnreachableObjects() drops everything nothing refers to anymore.
 */

const TAG = PDFName.of('PDFEditorSourcePage');
const TYPE = PDFName.of('Type');
const PAGE = PDFName.of('Page');
const PAGES = PDFName.of('Pages');
const PARENT = PDFName.of('Parent');
const KIDS = PDFName.of('Kids');

/** Marks each page of a source document with `${sourceId}:${index}`. */
export function tagSourcePages(doc, sourceId) {
  doc.getPages().forEach((page, index) => {
    page.node.set(TAG, PDFString.of(`${sourceId}:${index}`));
  });
}

/** The tag that identifies the source page a page dictionary came from. */
export const sourceTagKey = (sourceId, index) => `${sourceId}:${index}`;

function pageTreeNodeRefs(doc) {
  const refs = new Set();
  const stack = [doc.catalog.get(PAGES)];
  while (stack.length > 0) {
    const ref = stack.pop();
    if (!(ref instanceof PDFRef) || refs.has(ref)) continue;
    const node = doc.context.lookup(ref);
    if (!(node instanceof PDFDict) || node.get(TYPE) !== PAGES) continue;
    refs.add(ref);
    const kids = node.lookup(KIDS);
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) stack.push(kids.get(i));
  }
  return refs;
}

/**
 * Rewrites references to page dictionaries that are not in the output page
 * tree, then removes the source tags from the output pages.
 * @param {import('pdf-lib').PDFDocument} doc
 */
export function rewireStrayPageReferences(doc) {
  const { context } = doc;
  const pages = doc.getPages();
  const outputPages = new Set(pages.map((page) => page.ref));
  const treeNodes = pageTreeNodeRefs(doc);

  // If a source page was exported more than once, links go to its first copy.
  const outputRefByTag = new Map();
  for (const page of pages) {
    const tag = page.node.get(TAG);
    if (tag instanceof PDFString && !outputRefByTag.has(tag.asString())) {
      outputRefByTag.set(tag.asString(), page.ref);
    }
  }

  /** Returns the ref to use instead, or undefined if `ref` isn't a page. */
  function replacementFor(ref) {
    const target = context.lookup(ref);
    if (!(target instanceof PDFDict)) return undefined;
    const type = target.get(TYPE);
    if (type === PAGE) {
      if (outputPages.has(ref)) return ref;
      const tag = target.get(TAG);
      return (tag instanceof PDFString && outputRefByTag.get(tag.asString())) || PDFNull;
    }
    if (type === PAGES) return treeNodes.has(ref) ? ref : PDFNull;
    return undefined;
  }

  const visited = new Set();
  // Iterative walk: chains such as article beads can be long.
  /** @type {{ value: any, replace: (v: any) => void }[]} */
  const stack = [];

  for (const page of pages) {
    for (const [key, value] of page.node.entries()) {
      if (key === PARENT || key === TAG) continue;
      stack.push({ value, replace: (v) => page.node.set(key, v) });
    }
  }

  while (stack.length > 0) {
    const { value, replace } = stack.pop();
    let object = value;
    if (value instanceof PDFRef) {
      const replacement = replacementFor(value);
      if (replacement !== undefined) {
        if (replacement !== value) replace(replacement);
        continue;
      }
      if (visited.has(value)) continue;
      visited.add(value);
      object = context.lookup(value);
    }
    if (object instanceof PDFStream) object = object.dict;
    if (object instanceof PDFDict) {
      for (const [key, child] of object.entries()) {
        stack.push({ value: child, replace: (v) => object.set(key, v) });
      }
    } else if (object instanceof PDFArray) {
      for (let i = 0; i < object.size(); i++) {
        const index = i;
        stack.push({ value: object.get(index), replace: (v) => object.set(index, v) });
      }
    }
  }

  for (const page of pages) page.node.delete(TAG);
}

/**
 * Deletes indirect objects that can't be reached from the trailer. pdf-lib
 * writes every object it holds, referenced or not, so without this the
 * stray copies would still be saved.
 * Call after `doc.flush()`, so embedded fonts and images exist as objects.
 * @param {import('pdf-lib').PDFDocument} doc
 */
export function removeUnreachableObjects(doc) {
  const { context } = doc;
  const { Root, Info, Encrypt } = context.trailerInfo;
  const reachable = new Set();
  const stack = [Root, Info, Encrypt].filter(Boolean);

  while (stack.length > 0) {
    let object = stack.pop();
    if (object instanceof PDFRef) {
      if (reachable.has(object)) continue;
      reachable.add(object);
      object = context.lookup(object);
    }
    if (object instanceof PDFStream) object = object.dict;
    if (object instanceof PDFDict) {
      for (const [, child] of object.entries()) stack.push(child);
    } else if (object instanceof PDFArray) {
      for (let i = 0; i < object.size(); i++) stack.push(object.get(i));
    }
  }

  let removed = 0;
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reachable.has(ref)) {
      context.delete(ref);
      removed += 1;
    }
  }
  return removed;
}
