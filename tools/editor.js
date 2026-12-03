// In-page text editor, injected by tools/edit_server.py into pages opened
// with ?edit. Makes leaf text blocks editable and posts changed blocks to
// /__editor/save. See tools/README.md.
//
// This script runs synchronously at the end of <body>, before deferred page
// scripts, so the inner HTML recorded below is the page as parsed from the
// source, before any script touched it.
(() => {
  'use strict';

  const UNIT_TAGS = ['p', 'h1', 'h2', 'h3', 'li', 'time'];
  const UNIT_SELECTOR = UNIT_TAGS.join(',');
  // Content that page scripts rewrite at runtime: the footer year and the
  // navigation links whose class and aria-current track the scroll position.
  // Units inside or containing these are skipped, or a save would write the
  // runtime state into the source.
  const SCRIPT_MANAGED_SELECTOR = 'nav, [data-year]';

  const STYLE = `
    .pe-unit { cursor: text; }
    .pe-unit:hover, .pe-unit:focus {
      outline: 1px dashed rgba(0, 102, 204, 0.6); outline-offset: 2px;
    }
    .pe-unit.pe-dirty { background: #fff6c2; }
    .pe-locked:hover {
      outline: 1px dotted #d22; outline-offset: 2px; cursor: not-allowed;
    }
    body { padding-bottom: 64px; }
    #pe-toolbar {
      position: fixed; right: 12px; bottom: 12px; z-index: 2147483647;
      display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 12px;
      font: 12px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #1d1d1f; background: rgba(255, 255, 255, 0.96);
      border: 1px solid #d2d2d7; border-radius: 8px;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12);
    }
    #pe-toolbar button {
      font: inherit; padding: 3px 10px; border-radius: 5px; cursor: pointer;
      border: 1px solid #c7c7cc; background: #fff; color: #1d1d1f;
    }
    #pe-toolbar button:disabled { opacity: 0.45; cursor: default; }
    #pe-toolbar .pe-save { background: #0066cc; border-color: #0066cc; color: #fff; }
    #pe-toolbar .pe-message { max-width: 340px; }
    #pe-toolbar .pe-error { color: #c00; }
  `;

  /** Leaf text blocks: unit-tag elements that contain no other unit-tag element. */
  function findUnits() {
    return [...document.body.querySelectorAll(UNIT_SELECTOR)].filter(
      (el) => !el.closest('svg') && !el.querySelector(UNIT_SELECTOR) &&
        !el.closest(SCRIPT_MANAGED_SELECTOR) &&
        !el.querySelector(SCRIPT_MANAGED_SELECTOR));
  }

  /**
   * Position of every element among all elements with the same tag and the
   * same inner HTML, in DOM order. This must mirror the server's match count.
   */
  function groupPositions() {
    const positions = new Map();
    for (const tag of UNIT_TAGS) {
      const seen = new Map();
      for (const el of document.getElementsByTagName(tag)) {
        const key = el.innerHTML;
        const group = seen.get(key) || [];
        group.push(el);
        seen.set(key, group);
      }
      for (const group of seen.values()) {
        group.forEach((el, index) => {
          positions.set(el, { occurrence: index, total: group.length });
        });
      }
    }
    return positions;
  }

  function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /** Same pattern the server uses to locate an element in the source. */
  function countInSource(source, tag, inner) {
    const pattern = new RegExp(
      `<${tag}(?:\\s[^>]*)?>${escapeRegExp(inner)}</${tag}>`, 'g');
    return (source.match(pattern) || []).length;
  }

  /** Inner HTML as the browser would serialise it after parsing. */
  function reserialise(rawInner) {
    const template = document.createElement('template');
    template.innerHTML = rawInner;
    return template.innerHTML;
  }

  /**
   * Finds the exact source text of a unit's inner HTML.
   *
   * Usually the browser's serialisation equals the source. When it does not
   * (entities, boolean attributes, unquoted attributes), every element with
   * this tag in the source is reserialised and compared. Units are leaves, so
   * the lazy match stops at the unit's own closing tag.
   *
   * @return {{raw: string}|{reason: string}}
   */
  function resolveSourceText(source, rec) {
    if (countInSource(source, rec.tag, rec.serialised) === rec.total) {
      return { raw: rec.serialised };
    }
    const anyElement = new RegExp(
      `<${rec.tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${rec.tag}>`, 'g');
    const spellings = new Set();
    for (const match of source.matchAll(anyElement)) {
      if (reserialise(match[1]) === rec.serialised) spellings.add(match[1]);
    }
    if (spellings.size !== 1) {
      return {
        reason: spellings.size === 0
          ? 'its text was not found in the source'
          : 'it is spelled differently in different places in the source',
      };
    }
    const [raw] = spellings;
    const count = countInSource(source, rec.tag, raw);
    if (count !== rec.total) {
      return {
        reason: `the source has ${count} copies but the page shows ${rec.total}`,
      };
    }
    return { raw };
  }

  /**
   * The unit's current inner HTML, cleaned of what the browser's editing
   * inserts, so that untouched units compare equal to their original.
   */
  function sanitise(rec) {
    const live = [...rec.el.querySelectorAll('*')];
    const clone = rec.el.cloneNode(true);
    const copies = [...clone.querySelectorAll('*')];
    live.forEach((node, index) => {
      const copy = copies[index];
      copy.removeAttribute('contenteditable');
      if (!rec.hadStyle) copy.removeAttribute('style');
      if (copy.tagName === 'B' || copy.tagName === 'I') {
        const replacement = document.createElement(copy.tagName === 'B' ? 'strong' : 'em');
        replacement.append(...copy.childNodes);
        copy.replaceWith(replacement);
      } else if (copy.tagName === 'SPAN' && !rec.originalSpans.has(node) &&
          ![...copy.attributes].some((a) => a.name === 'class' || a.name.startsWith('data-'))) {
        copy.replaceWith(...copy.childNodes);
      }
    });
    if (!rec.hadNbsp) {
      const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        walker.currentNode.data = walker.currentNode.data.replace(/ /g, ' ');
      }
    }
    let last = clone.lastChild;
    while (last && last.nodeType === Node.TEXT_NODE && !last.data.trim()) {
      last = last.previousSibling;
    }
    if (last && last.nodeName === 'BR' && !rec.endedWithBr) last.remove();
    return clone.innerHTML;
  }

  const positions = groupPositions();
  const records = findUnits().map((el) => {
    const serialised = el.innerHTML;
    return {
      el,
      tag: el.tagName.toLowerCase(),
      serialised,
      raw: null,
      ...positions.get(el),
      originalSpans: new Set(el.querySelectorAll('span')),
      hadStyle: /\sstyle="/.test(serialised),
      hadNbsp: serialised.includes('&nbsp;'),
      endedWithBr: /<br>\s*$/.test(serialised),
      editable: false,
      reason: null,
    };
  });

  let leaving = false;
  let saving = false;

  function editableRecords() {
    return records.filter((rec) => rec.editable);
  }

  /** The edits a save would send, in the protocol of /__editor/save. */
  function collectEdits() {
    const edits = [];
    for (const rec of editableRecords()) {
      const html = sanitise(rec);
      if (html !== rec.serialised) {
        edits.push({
          tag: rec.tag, original: rec.raw, occurrence: rec.occurrence,
          total: rec.total, html,
        });
      }
    }
    return edits;
  }

  // Toolbar.
  const toolbar = document.createElement('div');
  toolbar.id = 'pe-toolbar';
  toolbar.innerHTML =
    '<strong>Edit mode</strong><span class="pe-message">Checking source…</span>' +
    '<button type="button" class="pe-save" disabled>Save</button>' +
    '<button type="button" class="pe-discard">Discard</button>';
  const message = toolbar.querySelector('.pe-message');
  const saveButton = toolbar.querySelector('.pe-save');
  const discardButton = toolbar.querySelector('.pe-discard');

  function dirtyCount() {
    return editableRecords().filter((rec) => rec.el.classList.contains('pe-dirty')).length;
  }

  function showStatus() {
    const dirty = dirtyCount();
    const locked = records.length - editableRecords().length;
    message.className = 'pe-message';
    message.textContent = `${dirty} changed` + (locked ? ` · ${locked} locked` : '');
    saveButton.disabled = dirty === 0 || saving;
  }

  function showMessage(text, isError) {
    message.className = 'pe-message' + (isError ? ' pe-error' : '');
    message.textContent = text;
  }

  function unitOf(node) {
    const el = node instanceof Element ? node : node.parentElement;
    const unit = el && el.closest('.pe-unit');
    return unit && unit.isContentEditable ? unit : null;
  }

  async function save() {
    const edits = collectEdits();
    if (!edits.length) return;
    saving = true;
    saveButton.disabled = true;
    showMessage('Saving…', false);
    let response;
    let result;
    try {
      response = await fetch('/__editor/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: location.pathname, edits }),
      });
      result = await response.json();
    } catch (error) {
      saving = false;
      showMessage(`Save failed: ${error.message}. See the server log.`, true);
      saveButton.disabled = false;
      return;
    }
    saving = false;
    if (!response.ok) {
      showMessage(result.error, true);
      saveButton.disabled = false;
      return;
    }
    showMessage(`Saved ${edits.length}`, false);
    leaving = true;
    setTimeout(() => location.reload(), 600);
  }

  // Event handlers. Listeners on document use the capture phase so they run
  // before the page's own handlers.
  document.addEventListener('keydown', (event) => {
    if (!unitOf(event.target)) return;
    if (event.key === 'Enter') {
      event.preventDefault();  // No new paragraphs or line breaks.
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    // Bold and italic are allowed; other formatting shortcuts are blocked.
    if (mod && ['u', 'U'].includes(event.key)) event.preventDefault();
  }, true);

  document.addEventListener('paste', (event) => {
    if (!unitOf(event.target)) return;
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain').replace(/\s*[\r\n]+\s*/g, ' ');
    document.execCommand('insertText', false, text);
  }, true);

  document.addEventListener('drop', (event) => {
    if (unitOf(event.target)) event.preventDefault();
  }, true);

  document.addEventListener('input', (event) => {
    const unit = unitOf(event.target);
    if (!unit) return;
    const rec = records.find((r) => r.el === unit);
    unit.classList.toggle('pe-dirty', sanitise(rec) !== rec.serialised);
    showStatus();
  }, true);

  document.addEventListener('click', (event) => {
    const link = event.target.closest && event.target.closest('a');
    if (!link || toolbar.contains(link)) return;
    // Links never navigate in edit mode, except in-page anchors outside the
    // editable text; inside a unit a click only places the caret.
    const inPageAnchor = (link.getAttribute('href') || '').startsWith('#');
    if (link.closest('.pe-unit') || !inPageAnchor) event.preventDefault();
  }, true);

  window.addEventListener('beforeunload', (event) => {
    if (leaving || dirtyCount() === 0) return;
    event.preventDefault();
    event.returnValue = '';
  });

  saveButton.addEventListener('click', save);
  discardButton.addEventListener('click', () => {
    leaving = true;
    location.reload();
  });

  /** Checks every unit against the raw source and enables the matchable ones. */
  async function init() {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    document.body.append(toolbar);

    const response = await fetch(location.pathname, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Cannot fetch source: HTTP ${response.status}`);
    const source = await response.text();

    for (const rec of records) {
      const resolved = resolveSourceText(source, rec);
      if (resolved.raw === undefined) {
        rec.reason = resolved.reason;
        rec.el.classList.add('pe-locked');
        rec.el.title = `Not editable here: ${resolved.reason}`;
        console.warn(`[editor] Not editable: <${rec.tag}> ${rec.serialised.slice(0, 80)}: ${resolved.reason}`);
        continue;
      }
      rec.raw = resolved.raw;
      rec.editable = true;
      rec.el.classList.add('pe-unit');
      rec.el.contentEditable = 'true';
      rec.el.spellcheck = true;
      // Icons are not text: keep them out of the caret's way.
      rec.el.querySelectorAll('svg').forEach((svg) => svg.setAttribute('contenteditable', 'false'));
    }
    const summary = {
      editable: editableRecords().length,
      locked: records.length - editableRecords().length,
    };
    console.info(`[editor] ${summary.editable} editable units, ${summary.locked} locked.`);
    showStatus();
    return summary;
  }

  const ready = init().catch((error) => {
    showMessage(`Editor failed to start: ${error.message}`, true);
    throw error;
  });

  // Read-only handle for inspection and automated checks.
  window.__pageEditor = { ready, records, collectEdits };
})();
