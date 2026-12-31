/**
 * Enhances native WebView2/Chromium scrollbars to match Windows 11 File Explorer:
 * - Idle/scrolling: sleek 2px vertical/horizontal indicator line with top/bottom arrow space reserved.
 * - Hover/drag over scrollbar gutter: smoothly thickens to a 6px rounded pill and reveals rounded ▲▼ arrows.
 * Zero layout shift because track width (12px) and button height (14px) are always reserved.
 */

const GUTTER_SIZE = 16;

let activeEl: HTMLElement | null = null;
let dragging = false;
let initialized = false;

function setHovered(el: HTMLElement | null) {
  if (activeEl === el) return;
  if (activeEl) activeEl.classList.remove("is-sb-hover");
  activeEl = el;
  if (activeEl) activeEl.classList.add("is-sb-hover");
}

function findHoveredScrollbarTarget(x: number, y: number, target: EventTarget | null): HTMLElement | null {
  let node: HTMLElement | null =
    target instanceof HTMLElement
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;

  while (node && node !== document.documentElement) {
    const hasVScroll = node.scrollHeight > node.clientHeight + 1;
    const hasHScroll = node.scrollWidth > node.clientWidth + 1;
    if (hasVScroll || hasHScroll) {
      const style = getComputedStyle(node);
      const vOverflow = hasVScroll && /(auto|scroll)/.test(style.overflowY);
      const hOverflow = hasHScroll && /(auto|scroll)/.test(style.overflowX);
      if (vOverflow || hOverflow) {
        const rect = node.getBoundingClientRect();
        const insideV =
          vOverflow &&
          x >= rect.right - GUTTER_SIZE &&
          x <= rect.right + 2 &&
          y >= rect.top &&
          y <= rect.bottom;
        const insideH =
          hOverflow &&
          y >= rect.bottom - GUTTER_SIZE &&
          y <= rect.bottom + 2 &&
          x >= rect.left &&
          x <= rect.right;
        if (insideV || insideH) {
          return node;
        }
      }
    }
    node = node.parentElement;
  }
  return null;
}

export function initFluentScrollbars() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  window.addEventListener(
    "pointermove",
    (e) => {
      // Auto-clear dragging if a native scrollbar thumb drag swallowed pointerup
      if (dragging && e.buttons === 0) {
        dragging = false;
      }
      if (dragging) return;
      setHovered(findHoveredScrollbarTarget(e.clientX, e.clientY, e.target));
    },
    { passive: true }
  );

  window.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0) return;
      const hit = findHoveredScrollbarTarget(e.clientX, e.clientY, e.target);
      if (hit) {
        dragging = true;
        setHovered(hit);
      }
    },
    { passive: true, capture: true }
  );

  window.addEventListener(
    "pointerup",
    (e) => {
      if (!dragging) return;
      dragging = false;
      setHovered(findHoveredScrollbarTarget(e.clientX, e.clientY, e.target));
    },
    { passive: true, capture: true }
  );

  window.addEventListener(
    "pointercancel",
    () => {
      dragging = false;
      setHovered(null);
    },
    { passive: true }
  );

  document.addEventListener("pointerleave", () => {
    if (!dragging) setHovered(null);
  });

  window.addEventListener("blur", () => {
    dragging = false;
    setHovered(null);
  });
}
