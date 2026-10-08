"use strict";

(() => {
  if (window.__learnEnglishMixedReadingLoaded) return;
  window.__learnEnglishMixedReadingLoaded = true;

  const WRAPPER = "data-mixed-reading-sentence";
  const POPUP = "data-mixed-reading-popup";
  const BLOCK = "data-mixed-reading-block";
  const originalText = new WeakMap();
  const originalPlaceholder = new WeakMap();
  const originalTitle = new WeakMap();
  const originalActionStyle = new WeakMap();
  const originalActionAriaLabel = new WeakMap();
  const actionLabelWrappers = new WeakMap();
  const actionLabelTexts = new WeakMap();
  const actionLabelLayouts = new WeakMap();
  const originalLinkChildren = new WeakMap();
  const originalBlockChildren = new WeakMap();
  const sentenceSource = new WeakMap();
  const wrapperLinks = new WeakMap();
  const wrapperLinkSpans = new WeakMap();
  const termDetails = new WeakMap();
  const placeholderDetails = new WeakMap();
  const wrappers = new Set();
  const blocks = new Set();
  const linksToRestore = new Set();
  const placeholders = new Set();
  const actionInputs = new Set();
  const actionLabelsPending = new WeakSet();
  const placeholderRetries = new Map();
  let enabled = false;
  let observer = null;
  let actionLabelResizeObserver = null;
  let popup = null;
  let scanQueued = false;
  let scanRunning = false;

  const STATE_LABELS = {
    untracked: "未收录",
    learning: "学习中",
    mastered: "阅读掌握",
  };

  function send(message) {
    return browser.runtime.sendMessage(message);
  }

  function isVisible(element) {
    if (!element || !element.isConnected) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  }

  function isSiteExcluded(element) {
    if (!element || !["chatgpt.com", "chat.openai.com"].includes(location.hostname)) return false;
    if (element.closest("#app-shell-sidebar,#stage-sidebar,#stage-slideover-sidebar")) return true;
    const historyNav = 'nav[aria-label="聊天记录"],nav[aria-label="Chat history"]';
    if (element.closest(historyNav)) return true;
    // The history menu and profile controls can be siblings of the nav. Scope
    // their containing panel, including the mobile history drawer.
    const panel = element.closest('aside,[role="dialog"]');
    return Boolean(panel?.querySelector(historyNav));
  }

  function isExcluded(element) {
    if (!element) return true;
    if (isSiteExcluded(element)) return true;
    return Boolean(element.closest(
      `script,style,noscript,template,svg,canvas,code,pre,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[${WRAPPER}],[${BLOCK}],[${POPUP}]`,
    ));
  }

  function splitSentences(value) {
    if (typeof Intl.Segmenter === "function") {
      return [...new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(value)].map((part) => part.segment);
    }
    return value.match(/[^.!?。！？]+[.!?。！？]*\s*/gu) || [value];
  }

  function hasWords(value) {
    return /[A-Za-z\u3400-\u9fff]/u.test(value);
  }

  function createStyle() {
    if (document.getElementById("learn-english-mixed-reading-style")) return;
    const style = document.createElement("style");
    style.id = "learn-english-mixed-reading-style";
    style.textContent = `
      .lr-mixed-term { cursor: pointer !important; color: inherit !important; -webkit-text-fill-color: currentColor !important; background: transparent !important; border-radius: 1px !important; outline: none !important; text-decoration: none !important; }
      .lr-mixed-term.lr-untracked { border-bottom: 1px dashed #888888 !important; }
      .lr-mixed-term.lr-learning { border-bottom: 1px solid #888888 !important; }
      .lr-mixed-term.lr-mastered { border-bottom: 1px solid transparent !important; }
      .lr-mixed-term:hover { background: #88888818 !important; }
      .lr-mixed-term:focus-visible { outline: 2px solid #888888 !important; outline-offset: 2px !important; }
      .lr-mixed-retry { margin-inline-start: 8px !important; padding: 2px 7px !important; border: 1px solid #88888860 !important; border-radius: 4px !important; color: inherit !important; background: #88888818 !important; font: 12px/1.4 -apple-system, BlinkMacSystemFont, sans-serif !important; cursor: pointer !important; }
      .lr-mixed-popover { --lr-surface: #ffffff; --lr-text: #292d30; --lr-muted: #697078; --lr-line: #e1e4e7; --lr-inset: #f5f6f7; --lr-button: #edf0f2; --lr-button-text: #30363b; --lr-success: #697078; position: fixed !important; z-index: 2147483647 !important; right: 20px !important; bottom: 20px !important; box-sizing: border-box !important; width: min(360px, calc(100vw - 32px)) !important; max-height: min(70vh, 520px) !important; overflow: auto !important; padding: 20px !important; border: 1px solid var(--lr-line) !important; border-radius: 12px !important; color: var(--lr-text) !important; background: var(--lr-surface) !important; box-shadow: 0 8px 28px #00000020 !important; text-align: left !important; font: 14px/1.55 -apple-system, BlinkMacSystemFont, sans-serif !important; color-scheme: light !important; }
      .lr-mixed-popover[data-lr-theme="dark"] { --lr-surface: #222528; --lr-text: #e2e5e8; --lr-muted: #a1a8af; --lr-line: #3a3f44; --lr-inset: #292d31; --lr-button: #3a4046; --lr-button-text: #e2e5e8; --lr-success: #a1a8af; color-scheme: dark !important; box-shadow: 0 8px 28px #00000048 !important; }
      .lr-mixed-popover * { box-sizing: border-box !important; font-family: -apple-system, BlinkMacSystemFont, sans-serif !important; -webkit-text-fill-color: currentColor !important; }
      .lr-mixed-popover button { min-height: 36px !important; padding: 7px 12px !important; border: 1px solid transparent !important; border-radius: 6px !important; color: var(--lr-button-text) !important; background: var(--lr-button) !important; font-size: 13px !important; font-weight: 600 !important; line-height: 1.4 !important; white-space: nowrap !important; cursor: pointer !important; }
      .lr-mixed-popover button.lr-secondary { color: var(--lr-text) !important; border-color: var(--lr-line) !important; background: transparent !important; }
      .lr-mixed-popover button:disabled { color: var(--lr-muted) !important; background: var(--lr-inset) !important; cursor: default !important; }
      .lr-mixed-popover button:focus-visible { outline: 2px solid var(--lr-muted) !important; outline-offset: 2px !important; }
      .lr-mixed-popover button.lr-close { float: right !important; width: 28px !important; min-height: 28px !important; margin: -4px -5px 0 0 !important; padding: 0 !important; color: var(--lr-muted) !important; background: transparent !important; font-size: 21px !important; font-weight: 400 !important; }
      .lr-mixed-popover h2 { margin: 0 28px 4px 0 !important; color: var(--lr-text) !important; font: 600 20px/1.35 -apple-system, BlinkMacSystemFont, sans-serif !important; overflow-wrap: anywhere !important; }
      .lr-mixed-popover p { margin: 5px 0 12px !important; color: var(--lr-text) !important; }
      .lr-mixed-popover .lr-state { margin: 0 0 18px !important; color: var(--lr-muted) !important; font-size: 12px !important; }
      .lr-mixed-popover .lr-label { margin: 14px 0 5px !important; color: var(--lr-muted) !important; font-size: 12px !important; font-weight: 400 !important; letter-spacing: 0 !important; }
      .lr-mixed-popover blockquote { margin: 0 !important; padding: 10px 12px !important; border: 0 !important; border-radius: 6px !important; color: var(--lr-text) !important; background: var(--lr-inset) !important; font-size: 13px !important; line-height: 1.65 !important; overflow-wrap: anywhere !important; }
      .lr-mixed-popover .lr-actions { display: flex !important; flex-wrap: wrap !important; gap: 8px !important; margin-top: 18px !important; padding-top: 14px !important; border-top: 1px solid var(--lr-line) !important; }
      .lr-mixed-popover .lr-placeholder-terms { flex-direction: column !important; align-items: stretch !important; }
      .lr-mixed-popover .lr-status { margin: 8px 0 0 !important; color: var(--lr-success) !important; font-size: 12px !important; }
      .lr-mixed-popover .lr-status:empty { display: none !important; }
      .lr-mixed-action-wrap { position: relative !important; }
      .lr-mixed-action-overlay { position: absolute !important; inset: 0 !important; z-index: 1 !important; display: flex !important; align-items: center !important; box-sizing: border-box !important; overflow: visible !important; white-space: nowrap !important; pointer-events: none !important; }
      .lr-mixed-action-wrap > input.lr-mixed-action-value { position: absolute !important; inset: 0 !important; z-index: 0 !important; box-sizing: border-box !important; width: 100% !important; height: 100% !important; margin: 0 !important; opacity: 0 !important; }
    `;
    (document.head || document.documentElement).append(style);
  }

  function visibleTextNodes(root) {
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const value = node.nodeValue || "";
        const parent = node.parentElement;
        if (!value.trim() || !hasWords(value) || !parent || isExcluded(parent) || !isVisible(parent)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node;
    while ((node = walker.nextNode())) nodes.push(node);
    return nodes;
  }

  function openRoots(root, output = []) {
    output.push(root);
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) openRoots(element.shadowRoot, output);
    }
    return output;
  }

  function makeSentenceWrapper(text, linkElements = new Map(), linkSpans = []) {
    const wrapper = document.createElement("span");
    wrapper.setAttribute(WRAPPER, "");
    originalText.set(wrapper, text);
    sentenceSource.set(wrapper, text);
    wrapperLinks.set(wrapper, linkElements);
    wrapperLinkSpans.set(wrapper, linkSpans);
    wrappers.add(wrapper);
    wrapper.append(document.createTextNode(text));
    return wrapper;
  }

  function restoreSentenceSource(wrapper, source) {
    wrapper.replaceChildren();
    const linkElements = wrapperLinks.get(wrapper) || new Map();
    const linkSpans = wrapperLinkSpans.get(wrapper) || [];
    let cursor = 0;
    for (const span of linkSpans) {
      const link = linkElements.get(span.id);
      if (!link) continue;
      wrapper.append(document.createTextNode(source.slice(cursor, span.start)));
      wrapper.append(link);
      cursor = span.end;
    }
    wrapper.append(document.createTextNode(source.slice(cursor)));
  }

  async function renderSentence(wrapper, source, links = []) {
    if (!enabled || !wrapper.isConnected || isSiteExcluded(wrapper)) return;
    try {
      const response = await send({ type: "translate-sentence", text: source, links });
      if (!enabled || !wrapper.isConnected || isSiteExcluded(wrapper)) return;
      const segments = response && response.segments;
      if (!Array.isArray(segments) || !segments.length) throw new Error("翻译结果为空");
      wrapper.replaceChildren();
      const linkElements = wrapperLinks.get(wrapper) || new Map();
      const attachedLinks = new Set();
      for (const segment of segments) {
        let target = wrapper;
        const linkedElement = segment.link_id && linkElements.get(segment.link_id);
        if (linkedElement) {
          if (!attachedLinks.has(linkedElement)) {
            if (!originalLinkChildren.has(linkedElement)) {
              originalLinkChildren.set(linkedElement, [...linkedElement.childNodes]);
              linksToRestore.add(linkedElement);
            }
            linkedElement.replaceChildren();
            wrapper.append(linkedElement);
            attachedLinks.add(linkedElement);
          }
          target = linkedElement;
        }
        if (segment.kind !== "vocabulary" || !segment.term) {
          target.append(document.createTextNode(segment.text || ""));
          continue;
        }
        const term = document.createElement("span");
        const state = Object.hasOwn(STATE_LABELS, segment.state) ? segment.state : "untracked";
        const insideControl = Boolean(target.closest("a,button,[role='button'],[role='link'],[role='menuitem']"));
        term.className = `lr-mixed-term lr-${state}`;
        term.textContent = segment.text || "";
        term.title = `${STATE_LABELS[state]} · ${segment.meaning_zh || "点击查看释义"}${insideControl ? " · 按住 Option/Alt 点击查词" : ""}`;
        termDetails.set(term, {
          term: segment.term,
          itemId: segment.item_id || null,
          state,
          meaningZh: segment.meaning_zh || "",
          displayText: segment.text || "",
        });
        if (!insideControl) {
          term.tabIndex = 0;
          term.setAttribute("role", "button");
          term.setAttribute("aria-label", `${STATE_LABELS[state]}：${segment.text || segment.term}`);
        }
        target.append(term);
      }
    } catch {
      if (!enabled || !wrapper.isConnected || isSiteExcluded(wrapper)) return;
      restoreSentenceSource(wrapper, source);
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "lr-mixed-retry";
      retry.textContent = "重试翻译";
      retry.setAttribute("aria-label", "重试此句翻译");
      const retryLinks = wrapperLinkSpans.get(wrapper) || [];
      retry.addEventListener("click", (event) => {
        event.stopPropagation();
        void renderSentence(wrapper, source, retryLinks);
      });
      wrapper.append(retry);
    }
  }

  async function translateTextNode(node) {
    if (!enabled || !node.isConnected || isExcluded(node.parentElement)) return;
    const source = node.nodeValue || "";
    const parts = splitSentences(source);
    if (!parts.length) return;
    const fragment = document.createDocumentFragment();
    const toTranslate = [];
    for (const part of parts) {
      if (!hasWords(part)) {
        fragment.append(document.createTextNode(part));
        continue;
      }
      const wrapper = makeSentenceWrapper(part);
      fragment.append(wrapper);
      toTranslate.push([wrapper, part]);
    }
    node.replaceWith(fragment);
    await Promise.all(toTranslate.map(([wrapper, part]) => renderSentence(wrapper, part)));
  }

  function visibleBlockSource(block) {
    if (!isVisible(block) || isExcluded(block)) return null;
    const blockColor = getComputedStyle(block).color;
    if (block.querySelector("[role='link'],button,input,textarea,select,[role='button'],[role='menuitem'],[contenteditable]:not([contenteditable='false']),br,script,style,noscript,template,svg,canvas,code,pre")) return null;
    const allowedInlineTags = new Set(["A", "SPAN", "STRONG", "EM", "B", "I", "U", "S", "MARK", "SMALL", "ABBR", "CITE", "Q", "SUB", "SUP"]);
    for (const element of block.querySelectorAll("*")) {
      if (!allowedInlineTags.has(element.tagName)) return null;
      if (!isVisible(element)) return null;
    }
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) {
      if (!node.parentElement || isExcluded(node.parentElement) || !isVisible(node.parentElement)) return null;
      // Keep styled descendants in place; flattening them can erase a site's
      // dark-mode text color. The text-node path preserves those elements.
      if ((node.nodeValue || "").trim() && getComputedStyle(node.parentElement).color !== blockColor) return null;
      nodes.push(node);
    }
    const linkElements = new Map();
    const links = [];
    let text = "";
    for (const entry of nodes) {
      const value = entry.nodeValue || "";
      const ancestorLink = entry.parentElement?.closest("a") || null;
      const anchor = ancestorLink && ancestorLink !== block && block.contains(ancestorLink) ? ancestorLink : null;
      const start = text.length;
      text += value;
      if (!anchor || !value) continue;
      let link = links.find((candidate) => candidate.element === anchor);
      if (!link) {
        link = { id: `link-${links.length}`, element: anchor, start, end: text.length, text: value };
        links.push(link);
        linkElements.set(link.id, anchor);
      } else {
        link.end = text.length;
        link.text += value;
      }
    }
    const sentenceParts = splitSentences(text);
    const boundaries = [];
    let boundary = 0;
    for (const part of sentenceParts.slice(0, -1)) {
      boundary += part.length;
      boundaries.push(boundary);
    }
    if (links.some((link) => boundaries.some((point) => link.start < point && link.end > point))) return null;
    return hasWords(text)
      ? { text, children: [...block.childNodes], links, linkElements }
      : null;
  }

  function prioritizeViewport(entries) {
    const onScreen = [];
    const offScreen = [];
    for (const entry of entries) {
      const element = entry.getBoundingClientRect ? entry : entry.parentElement;
      const rect = element?.getBoundingClientRect();
      const intersects = rect && rect.bottom > 0 && rect.top < window.innerHeight
        && rect.right > 0 && rect.left < window.innerWidth;
      (intersects ? onScreen : offScreen).push(entry);
    }
    return [...onScreen, ...offScreen];
  }

  async function translateInlineBlocks(root, limit = Infinity, preferViewport = false) {
    const selector = "p,h1,h2,h3,h4,h5,h6,blockquote,li,label,div,td,th,a,button,[role='button'],[role='link'],[role='menuitem']";
    let candidates = [...root.querySelectorAll(selector)];
    if (root.matches?.(selector)) candidates.unshift(root);
    if (preferViewport) candidates = prioritizeViewport(candidates);
    let translated = 0;
    for (const block of candidates) {
      if (!enabled) return;
      if (block.hasAttribute(BLOCK) || block.parentElement?.closest(`[${BLOCK}]`)) continue;
      const source = visibleBlockSource(block);
      if (!source) continue;
      originalBlockChildren.set(block, source.children);
      for (const link of source.links) {
        if (!originalLinkChildren.has(link.element)) {
          originalLinkChildren.set(link.element, [...link.element.childNodes]);
          linksToRestore.add(link.element);
        }
      }
      blocks.add(block);
      block.setAttribute(BLOCK, "");
      const fragment = document.createDocumentFragment();
      const sentences = splitSentences(source.text);
      const pending = [];
      let sourceOffset = 0;
      for (const sentence of sentences) {
        if (!hasWords(sentence)) {
          fragment.append(document.createTextNode(sentence));
          sourceOffset += sentence.length;
          continue;
        }
        const sentenceEnd = sourceOffset + sentence.length;
        const sentenceLinks = source.links
          .filter((link) => link.start >= sourceOffset && link.end <= sentenceEnd)
          .map((link) => ({ id: link.id, start: link.start - sourceOffset, end: link.end - sourceOffset, text: link.text }));
        const sentenceLinkElements = new Map(sentenceLinks.map((link) => [link.id, source.linkElements.get(link.id)]));
        const wrapper = makeSentenceWrapper(sentence, sentenceLinkElements, sentenceLinks);
        fragment.append(wrapper);
        pending.push([wrapper, sentence, sentenceLinks]);
        sourceOffset = sentenceEnd;
      }
      block.replaceChildren(fragment);
      for (const [wrapper, sentence, sentenceLinks] of pending) {
        if (!enabled) return;
        await renderSentence(wrapper, sentence, sentenceLinks);
      }
      translated += 1;
      if (translated >= limit) return true;
    }
    return translated > 0;
  }

  function placeholderDisplay(segments) {
    const markers = { untracked: "◌", learning: "•", mastered: "✓" };
    return segments.map((segment) => {
      if (segment.kind !== "vocabulary" || !segment.term) return segment.text || "";
      return `${markers[segment.state] || markers.untracked} ${segment.text || ""}`;
    }).join("");
  }

  function applyActionLabel(input, text) {
    const computed = getComputedStyle(input);
    const rect = input.getBoundingClientRect();
    const parent = input.parentElement;
    const parentWidth = parent?.clientWidth || 0;
    const wrapper = document.createElement("span");
    wrapper.className = "lr-mixed-action-wrap";
    wrapper.style.display = computed.display === "block" ? "block" : "inline-block";
    wrapper.style.boxSizing = "border-box";
    wrapper.style.width = `${rect.width}px`;
    wrapper.style.minHeight = `${rect.height}px`;
    wrapper.style.height = `${rect.height}px`;
    wrapper.style.maxWidth = "100%";
    wrapper.style.margin = computed.margin;
    wrapper.style.verticalAlign = computed.verticalAlign;
    wrapper.style.flex = computed.flex;
    wrapper.style.alignSelf = computed.alignSelf;
    wrapper.style.gridArea = computed.gridArea;
    wrapper.style.justifySelf = computed.justifySelf;
    wrapper.style.background = computed.background;
    wrapper.style.border = computed.border;
    wrapper.style.borderRadius = computed.borderRadius;
    wrapper.style.boxShadow = computed.boxShadow;
    wrapper.style.cursor = computed.cursor;

    const overlay = document.createElement("span");
    overlay.className = "lr-mixed-action-overlay";
    overlay.setAttribute(BLOCK, "");
    overlay.textContent = text;
    overlay.style.boxSizing = "border-box";
    overlay.style.justifyContent = computed.textAlign === "center"
      ? "center"
      : computed.textAlign === "right" || computed.textAlign === "end" ? "flex-end" : "flex-start";
    overlay.style.padding = computed.padding;
    overlay.style.font = computed.font;
    overlay.style.color = computed.color;
    overlay.style.letterSpacing = computed.letterSpacing;
    overlay.style.lineHeight = computed.lineHeight;
    overlay.style.textTransform = computed.textTransform;

    originalActionStyle.set(input, input.getAttribute("style"));
    originalActionAriaLabel.set(input, input.getAttribute("aria-label"));
    input.replaceWith(wrapper);
    input.classList.add("lr-mixed-action-value");
    input.style.setProperty("position", "absolute", "important");
    input.style.setProperty("inset", "0", "important");
    input.style.setProperty("width", "100%", "important");
    input.style.setProperty("height", "100%", "important");
    input.style.setProperty("margin", "0", "important");
    input.style.setProperty("opacity", "0", "important");
    wrapper.append(input, overlay);
    input.setAttribute("aria-label", text);
    actionLabelWrappers.set(input, wrapper);
    actionLabelTexts.set(input, overlay);
    actionLabelLayouts.set(input, {
      parent,
      widthRatio: parentWidth ? Math.min(1, rect.width / parentWidth) : 0,
      fluidWidth: parentWidth > 0 && rect.width / parentWidth >= 0.85,
    });
    if (parent) {
      if (!actionLabelResizeObserver) {
        actionLabelResizeObserver = new ResizeObserver((entries) => {
          for (const entry of entries) {
            for (const actionInput of actionInputs) {
              const layout = actionLabelLayouts.get(actionInput);
              const actionWrapper = actionLabelWrappers.get(actionInput);
              const actionOverlay = actionLabelTexts.get(actionInput);
              if (!layout || layout.parent !== entry.target || !actionWrapper?.isConnected || !actionOverlay) continue;
              const availableWidth = layout.parent.clientWidth;
              if (layout.fluidWidth && availableWidth > 0) {
                actionWrapper.style.width = `${availableWidth * layout.widthRatio}px`;
              }
              const currentStyle = getComputedStyle(actionInput);
              actionOverlay.style.font = currentStyle.font;
              actionOverlay.style.padding = currentStyle.padding;
              actionOverlay.style.color = currentStyle.color;
              actionWrapper.style.background = currentStyle.background;
              actionWrapper.style.border = currentStyle.border;
              actionWrapper.style.borderRadius = currentStyle.borderRadius;
              actionWrapper.style.boxShadow = currentStyle.boxShadow;
              actionWrapper.style.cursor = currentStyle.cursor;
              actionOverlay.style.lineHeight = currentStyle.lineHeight;
              actionOverlay.style.letterSpacing = currentStyle.letterSpacing;
            }
          }
        });
      }
      actionLabelResizeObserver.observe(parent);
    }
  }

  async function renderPlaceholder(input, source, retryButton = null) {
    try {
      const response = await send({ type: "translate-sentence", text: source });
      if (!enabled || !input.isConnected || isSiteExcluded(input) || input.value !== "") return;
      if (!Array.isArray(response.segments) || !response.segments.length) throw new Error("翻译结果为空");
      input.placeholder = placeholderDisplay(response.segments);
      placeholderDetails.set(input, { source, segments: response.segments });
      input.title = "按住 Option/Alt 并点击，可查看提示中的词汇状态和学习操作";
      retryButton?.remove();
      placeholderRetries.delete(input);
    } catch {
      if (!enabled || !input.isConnected || isSiteExcluded(input) || input.value !== "") return;
      input.placeholder = source;
      if (!retryButton) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "lr-mixed-retry";
        retry.setAttribute(POPUP, "");
        retry.textContent = "重试翻译";
        retry.setAttribute("aria-label", "重试输入提示翻译");
        retry.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          void renderPlaceholder(input, source, retry);
        });
        input.insertAdjacentElement("afterend", retry);
        placeholderRetries.set(input, retry);
      }
    }
  }

  async function translatePlaceholders() {
    const inputs = document.querySelectorAll("input[placeholder],textarea[placeholder]");
    for (const input of inputs) {
      if (isSiteExcluded(input) || !isVisible(input) || input.value !== "" || !input.placeholder.trim() || placeholders.has(input)) continue;
      const original = input.placeholder;
      placeholders.add(input);
      originalPlaceholder.set(input, original);
      originalTitle.set(input, input.getAttribute("title"));
      await renderPlaceholder(input, original);
    }
  }

  async function translateActionLabels() {
    const inputs = document.querySelectorAll("input[type='button'],input[type='submit'],input[type='reset']");
    for (const input of inputs) {
      if (isSiteExcluded(input) || !isVisible(input) || !input.value.trim() || actionInputs.has(input) || actionLabelsPending.has(input)) continue;
      await renderActionLabel(input, input.value);
    }
  }

  async function renderActionLabel(input, source, retryButton = null) {
    if (actionLabelsPending.has(input)) return;
    actionLabelsPending.add(input);
    try {
      const response = await send({ type: "translate-sentence", text: source });
      if (!enabled || !input.isConnected || isSiteExcluded(input) || input.value !== source) return;
      if (!Array.isArray(response.segments) || !response.segments.length) throw new Error("翻译结果为空");
      const details = { source, segments: response.segments };
      originalTitle.set(input, input.getAttribute("title"));
      applyActionLabel(input, placeholderDisplay(response.segments));
      actionInputs.add(input);
      placeholderDetails.set(input, details);
      input.title = "按住 Option/Alt 并点击，可查看按钮文字中的词汇状态和学习操作";
      retryButton?.remove();
      placeholderRetries.delete(input);
    } catch {
      if (!enabled || !input.isConnected || isSiteExcluded(input) || input.value !== source) return;
      if (!retryButton) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "lr-mixed-retry";
        retry.setAttribute(POPUP, "");
        retry.textContent = "重试翻译";
        retry.setAttribute("aria-label", "重试按钮文字翻译");
        retry.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          void renderActionLabel(input, source, retry);
        });
        input.insertAdjacentElement("afterend", retry);
        placeholderRetries.set(input, retry);
      }
    } finally {
      actionLabelsPending.delete(input);
    }
  }

  function chatGPTScanRoots() {
    const selector = '[data-talvt-turn-state],[data-testid^="conversation-turn-"],article[data-turn-id],[data-chatgpt-selection-message-id],[data-message-id]';
    const turns = [...document.querySelectorAll(selector)].filter((turn) => !turn.parentElement?.closest(selector));
    return [...turns.reverse().flatMap((turn) => openRoots(turn)), ...openRoots(document.body)];
  }

  async function scanChatGPT() {
    while (enabled) {
      let processed = false;
      // Rebuild after each block so new replies and the current viewport get
      // priority. Request order changes; document reading order does not.
      for (const root of chatGPTScanRoots()) {
        if (await translateInlineBlocks(root, 1, true)) {
          processed = true;
          break;
        }
        const node = prioritizeViewport(visibleTextNodes(root))[0];
        if (node) {
          await translateTextNode(node);
          processed = true;
          break;
        }
      }
      if (!processed) return;
    }
  }

  async function scan() {
    if (!enabled || !document.body) return;
    if (scanRunning) {
      scanQueued = true;
      return;
    }
    scanRunning = true;
    createStyle();
    if (!observer) {
      observer = new MutationObserver(() => {
        if (scanQueued || !enabled) return;
        scanQueued = true;
        queueMicrotask(() => {
          scanQueued = false;
          void scan();
        });
      });
      for (const root of openRoots(document.body)) {
        observer.observe(root, { childList: true, characterData: true, subtree: true });
      }
    }
    try {
      if (["chatgpt.com", "chat.openai.com"].includes(location.hostname)) {
        await scanChatGPT();
      } else {
        const roots = openRoots(document.body);
        for (const root of roots) await translateInlineBlocks(root);
        const nodes = roots.flatMap((root) => visibleTextNodes(root));
        for (const node of nodes) {
          if (!enabled) return;
          await translateTextNode(node);
        }
      }
      await translatePlaceholders();
      await translateActionLabels();
    } finally {
      scanRunning = false;
      if (scanQueued && enabled) {
        scanQueued = false;
        queueMicrotask(() => void scan());
      }
    }
  }

  function closePopover() {
    if (popup) popup.remove();
    popup = null;
  }

  function label(parent, text) {
    const element = document.createElement("p");
    element.className = "lr-label";
    element.textContent = text;
    parent.append(element);
  }

  function textElement(parent, tag, text, className) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = text;
    parent.append(element);
    return element;
  }

  function pageTheme(anchor) {
    for (let element = anchor; element; element = element.parentElement) {
      const background = getComputedStyle(element).backgroundColor;
      const channels = background.match(/[\d.]+/g)?.map(Number);
      if (!channels || channels.length < 3 || (channels.length > 3 && channels[3] < 0.7)) continue;
      const brightness = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      return brightness < 128 ? "dark" : "light";
    }
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function createPopover(labelText, closeLabel, onClose = closePopover, anchor = document.body) {
    closePopover();
    const panel = document.createElement("section");
    panel.className = "lr-mixed-popover";
    panel.setAttribute("data-lr-theme", pageTheme(anchor));
    panel.setAttribute(POPUP, "");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", labelText);
    popup = panel;
    document.body.append(panel);

    const close = document.createElement("button");
    close.type = "button";
    close.className = "lr-close";
    close.setAttribute("aria-label", closeLabel);
    close.textContent = "×";
    close.addEventListener("click", onClose);
    panel.append(close);
    return panel;
  }

  async function showTermPopover(element, details, sourceSentence = "", onChange = null) {
    const panel = createPopover("词汇释义和学习操作", "关闭释义", closePopover, element);
    textElement(panel, "h2", details.term);
    const stateLine = textElement(panel, "p", STATE_LABELS[details.state] || "未收录", "lr-state");
    const sentence = sourceSentence || sentenceSource.get(element.closest(`[${WRAPPER}]`)) || "";
    label(panel, "释义");
    const meaning = textElement(panel, "p", details.meaningZh || "正在查询释义…");
    label(panel, "网页原句");
    textElement(panel, "blockquote", sentence || "原句暂不可用");
    const actions = document.createElement("div");
    actions.className = "lr-actions";
    panel.append(actions);
    const resultLine = textElement(panel, "p", "", "lr-status");
    const recognize = document.createElement("button");
    recognize.type = "button";
    recognize.textContent = details.state === "mastered" ? "已认识" : "我认识";
    recognize.disabled = true;
    actions.append(recognize);
    const add = document.createElement("button");
    add.type = "button";
    add.className = "lr-secondary";
    add.textContent = details.itemId ? "已收录" : "加入学习";
    add.disabled = true;
    actions.append(add);
    resultLine.textContent = "正在检查本机学习记录…";

    try {
      const response = await send({ type: "lookup-term", term: details.term });
      if (popup !== panel) return;
      const lookup = response.lookup || {};
      const item = response.item || null;
      const meaningText = lookup.meaning_zh || details.meaningZh || "暂无释义";
      const hasMeaning = Boolean(meaningText.trim()) && !["暂无释义", "待补充释义", "释义暂时不可用"].includes(meaningText.trim());
      meaning.textContent = meaningText;
      if (item) {
        details.itemId = item.id;
        details.state = item.state || (item.status === "reading_mastered" ? "mastered" : "learning");
      } else {
        details.itemId = null;
        details.state = "untracked";
      }
      details.meaningZh = hasMeaning ? meaningText : details.meaningZh;
      syncTermElements(element, details);
      if (onChange) onChange(details);
      stateLine.textContent = STATE_LABELS[details.state] || "未收录";

      recognize.textContent = details.state === "mastered" ? "已认识" : "我认识";
      recognize.disabled = details.state === "mastered" || (!details.itemId && !hasMeaning);
      add.textContent = details.itemId ? "已收录" : "加入学习";
      add.disabled = Boolean(details.itemId) || !hasMeaning;
      resultLine.textContent = "";
      if (!details.itemId && !hasMeaning) resultLine.textContent = "暂无可用释义，请稍后再试";

      const ensureItem = async () => {
        if (details.itemId) return;
        if (!hasMeaning) throw new Error("暂无可用释义，请稍后再试");
        const created = await send({
          type: "add-item",
          item: {
            text: details.term,
            item_type: details.term.includes(" ") ? "phrase" : "word",
            meaning_zh: meaningText,
            priority: "recognize",
          },
        });
        details.itemId = created.id;
        details.state = "learning";
        details.meaningZh = meaningText;
      };
      const setBusy = (busy) => {
        recognize.disabled = busy || details.state === "mastered" || (!details.itemId && !hasMeaning);
        add.disabled = busy || Boolean(details.itemId) || !hasMeaning;
        add.textContent = details.itemId ? "已收录" : "加入学习";
      };

      recognize.addEventListener("click", async () => {
        setBusy(true);
        resultLine.textContent = "";
        try {
          await ensureItem();
          const result = await send({ type: "recognize-item", itemId: details.itemId });
          if (popup !== panel) return;
          details.state = result.state;
          details.displayText = details.term;
          syncTermElements(element, details);
          stateLine.textContent = STATE_LABELS[details.state];
          recognize.textContent = "已认识";
          resultLine.textContent = "已标记为阅读掌握";
          if (onChange) onChange(details);
        } catch (error) {
          if (popup !== panel) return;
          stateLine.textContent = STATE_LABELS[details.state];
          if (details.itemId) {
            syncTermElements(element, details);
          }
          resultLine.textContent = error.message || "标记失败，请重试";
        } finally {
          setBusy(false);
        }
      });

      add.addEventListener("click", async () => {
        setBusy(true);
        resultLine.textContent = "";
        try {
          await ensureItem();
          if (popup !== panel) return;
          syncTermElements(element, details);
          stateLine.textContent = "学习中";
          resultLine.textContent = "已加入学习，可继续标记认识";
          if (onChange) onChange(details);
        } catch (error) {
          if (popup !== panel) return;
          resultLine.textContent = error.message || "加入失败，请重试";
        } finally {
          setBusy(false);
        }
      });
    } catch (error) {
      meaning.textContent = details.meaningZh || "暂无释义";
      if (popup !== panel) return;
      resultLine.textContent = error.message || "查词失败，请重试";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "lr-secondary";
      retry.textContent = "重试查词";
      retry.addEventListener("click", () => void showTermPopover(element, details, sourceSentence, onChange));
      actions.append(retry);
    }
  }

  function showPlaceholderPopover(input, details) {
    const panel = createPopover("输入提示中的词汇状态", "关闭词汇状态", () => {
      closePopover();
      input.focus();
    }, input);
    textElement(panel, "h2", "输入提示中的词汇");
    label(panel, "网页原句");
    textElement(panel, "blockquote", details.source);
    const actions = document.createElement("div");
    actions.className = "lr-actions lr-placeholder-terms";
    panel.append(actions);

    for (const segment of details.segments.filter((entry) => entry.kind === "vocabulary" && entry.term)) {
      const state = Object.hasOwn(STATE_LABELS, segment.state) ? segment.state : "untracked";
      const termButton = document.createElement("button");
      termButton.type = "button";
      termButton.className = `lr-${state}`;
      termButton.textContent = `${STATE_LABELS[state]} · ${segment.text || segment.term}`;
      termButton.addEventListener("click", () => void showTermPopover(termButton, {
        term: segment.term,
        itemId: segment.item_id || null,
        state,
        meaningZh: segment.meaning_zh || "",
        displayText: segment.text || "",
      }, details.source, (updated) => {
        segment.item_id = updated.itemId;
        segment.state = updated.state;
        segment.text = updated.displayText;
        segment.meaning_zh = updated.meaningZh;
        const display = placeholderDisplay(details.segments);
        if (actionInputs.has(input)) {
          const overlay = actionLabelTexts.get(input);
          if (overlay) overlay.textContent = display;
          input.setAttribute("aria-label", display);
        } else input.placeholder = display;
        placeholderDetails.set(input, details);
        showPlaceholderPopover(input, details);
      }));
      actions.append(termButton);
    }
    if (!actions.childElementCount) textElement(panel, "p", "此提示中没有可标记的词汇。");
    textElement(panel, "p", "按住 Option/Alt 并点击输入框，可再次打开词汇状态。", "lr-status");
  }

  function updateTermElement(element, details) {
    element.className = `lr-mixed-term lr-${details.state}`;
    element.textContent = details.displayText || details.term;
    element.setAttribute("aria-label", `${STATE_LABELS[details.state]}：${element.textContent}`);
    const insideControl = element.parentElement?.closest("a,button,[role='button'],[role='link'],[role='menuitem']");
    element.title = `${STATE_LABELS[details.state]} · ${details.meaningZh || "点击查看释义"}${insideControl ? " · 按住 Option/Alt 点击查词" : ""}`;
    termDetails.set(element, details);
  }

  function syncTermElements(element, details) {
    const key = details.term.trim().toLowerCase();
    const matches = new Set([element]);
    for (const wrapper of wrappers) {
      if (!wrapper.isConnected) continue;
      for (const candidate of wrapper.querySelectorAll(".lr-mixed-term")) {
        if (termDetails.get(candidate)?.term.trim().toLowerCase() === key) matches.add(candidate);
      }
    }
    for (const candidate of matches) {
      const current = termDetails.get(candidate) || details;
      current.itemId = details.itemId;
      current.state = details.state;
      current.meaningZh = details.meaningZh;
      current.displayText = details.state === "mastered"
        ? current.term
        : current.displayText && current.displayText !== current.term
          ? current.displayText
          : current.meaningZh || current.term;
      updateTermElement(candidate, current);
    }
  }

  function handleClick(event) {
    if (!enabled) return;
    const retry = event.target.closest(".lr-mixed-retry");
    if (retry) return;
    const element = event.target.closest(".lr-mixed-term");
    if (element) {
      const insideControl = element.parentElement?.closest("a,button,[role='button'],[role='link'],[role='menuitem']");
      if (insideControl && !event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      const details = termDetails.get(element);
      if (details) void showTermPopover(element, { ...details });
      return;
    }
    const input = event.target.closest("input[placeholder],textarea[placeholder],input[type='button'],input[type='submit'],input[type='reset']");
    if (event.altKey && input && ((input.value === "" && input.hasAttribute("placeholder")) || actionInputs.has(input))) {
      const details = placeholderDetails.get(input);
      if (details) {
        event.preventDefault();
        event.stopPropagation();
        showPlaceholderPopover(input, details);
        return;
      }
    }
    if (popup && !popup.contains(event.target)) closePopover();
  }

  function handleKeydown(event) {
    if (event.key === "Escape") closePopover();
    if ((event.key === "Enter" || event.key === " ") && event.target.classList.contains("lr-mixed-term")) {
      event.preventDefault();
      const details = termDetails.get(event.target);
      if (details) void showTermPopover(event.target, { ...details });
    }
  }


  function restore() {
    if (observer) observer.disconnect();
    observer = null;
    if (actionLabelResizeObserver) actionLabelResizeObserver.disconnect();
    actionLabelResizeObserver = null;
    closePopover();
    for (const link of linksToRestore) {
      const children = originalLinkChildren.get(link);
      if (children) link.replaceChildren(...children);
    }
    linksToRestore.clear();
    for (const wrapper of wrappers) {
      const value = originalText.get(wrapper);
      if (wrapper.isConnected && value !== undefined) wrapper.replaceWith(document.createTextNode(value));
    }
    wrappers.clear();
    for (const block of blocks) {
      const children = originalBlockChildren.get(block);
      if (block.isConnected && children) block.replaceChildren(...children);
      if (block.hasAttribute(BLOCK)) block.removeAttribute(BLOCK);
    }
    blocks.clear();
    for (const input of placeholders) {
      const value = originalPlaceholder.get(input);
      if (input.isConnected && value !== undefined) input.placeholder = value;
      if (input.isConnected && originalTitle.has(input)) {
        const title = originalTitle.get(input);
        if (title === null) input.removeAttribute("title");
        else input.setAttribute("title", title);
      }
    }
    placeholders.clear();
    for (const input of actionInputs) {
      const wrapper = actionLabelWrappers.get(input);
      if (wrapper?.isConnected && wrapper.contains(input)) wrapper.replaceWith(input);
      if (input.isConnected) input.classList.remove("lr-mixed-action-value");
      if (input.isConnected && originalActionStyle.has(input)) {
        const style = originalActionStyle.get(input);
        if (style === null) input.removeAttribute("style");
        else input.setAttribute("style", style);
      }
      if (input.isConnected && originalActionAriaLabel.has(input)) {
        const ariaLabel = originalActionAriaLabel.get(input);
        if (ariaLabel === null) input.removeAttribute("aria-label");
        else input.setAttribute("aria-label", ariaLabel);
      }
      if (input.isConnected && originalTitle.has(input)) {
        const title = originalTitle.get(input);
        if (title === null) input.removeAttribute("title");
        else input.setAttribute("title", title);
      }
    }
    actionInputs.clear();
    for (const retry of placeholderRetries.values()) retry.remove();
    placeholderRetries.clear();
    document.getElementById("learn-english-mixed-reading-style")?.remove();
  }

  document.addEventListener("click", handleClick, true);
  document.addEventListener("keydown", handleKeydown, true);
  browser.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "site-state") return undefined;
    enabled = Boolean(message.enabled);
    if (enabled) void scan();
    else restore();
    return undefined;
  });

  void send({ type: "get-site-state", href: location.href })
    .then((state) => {
      enabled = Boolean(state && state.enabled);
      if (enabled) void scan();
    })
    .catch(() => undefined);
})();
