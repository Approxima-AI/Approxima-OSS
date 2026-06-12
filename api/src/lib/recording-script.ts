/**
 * Self-contained recording script injected into proxied pages.
 * Captures user interactions and sends natural language step descriptions
 * to the parent frame via postMessage.
 *
 * Ported from extension/content.ts — uses postMessage instead of chrome.runtime.sendMessage.
 */
export const RECORDING_SCRIPT = `
(function() {
  // Guard against double-injection
  if (window.__approxima_recording) return;
  window.__approxima_recording = true;

  // ── Element description ──────────────────────────────────────────────

  function getLabel(el) {
    var id = el.getAttribute("id");
    if (id) {
      var label = document.querySelector('label[for="' + CSS.escape(id) + '"]');
      if (label && label.textContent && label.textContent.trim()) return label.textContent.trim();
    }
    var parentLabel = el.closest("label");
    if (parentLabel) {
      var clone = parentLabel.cloneNode(true);
      clone.querySelectorAll("input, select, textarea").forEach(function(c) { c.remove(); });
      var text = clone.textContent ? clone.textContent.trim() : "";
      if (text) return text;
    }
    return null;
  }

  function isInteractive(tag, el) {
    if (["BUTTON", "A", "INPUT", "TEXTAREA", "SELECT", "SUMMARY"].indexOf(tag) !== -1) return true;
    var role = el.getAttribute("role");
    if (role && ["button", "link", "tab", "menuitem", "option", "checkbox", "switch", "radio"].indexOf(role) !== -1) return true;
    return false;
  }

  function getDirectText(el) {
    var text = "";
    for (var i = 0; i < el.childNodes.length; i++) {
      var node = el.childNodes[i];
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        var tag = node.tagName;
        if (["SPAN", "STRONG", "EM", "B", "I", "SMALL", "CODE", "MARK", "ABBR"].indexOf(tag) !== -1) {
          text += node.textContent;
        }
      }
    }
    return text.trim();
  }

  function getVisibleText(el) {
    var direct = getDirectText(el);
    if (direct && direct.length > 0 && direct.length < 60) return direct;
    var full = el.textContent ? el.textContent.trim() : "";
    if (full && full.length > 0 && full.length < 60) return full;
    return null;
  }

  function findMeaningfulTarget(el) {
    var current = el;
    for (var depth = 0; current && depth < 6; depth++, current = current.parentElement) {
      if (current === document.body || current === document.documentElement) break;
      var tag = current.tagName;
      if (isInteractive(tag, current)) return current;
      if (current.getAttribute("aria-label") && current.getAttribute("aria-label").trim()) return current;
      var directText = getDirectText(current);
      if (directText && directText.length > 0 && directText.length < 60) return current;
    }
    return null;
  }

  function describeElement(el) {
    var ariaLabel = el.getAttribute("aria-label") ? el.getAttribute("aria-label").trim() : null;
    var title = el.getAttribute("title") ? el.getAttribute("title").trim() : null;
    var tag = el.tagName;
    var role = el.getAttribute("role");

    if (tag === "BUTTON" || role === "button") {
      var text = getVisibleText(el);
      if (text) return 'the "' + text + '" button';
      if (ariaLabel) return 'the "' + ariaLabel + '" button';
      if (title) return 'the "' + title + '" button';
      var img = el.querySelector("img[alt]");
      if (img) return 'the "' + img.getAttribute("alt") + '" button';
      return null;
    }

    if (tag === "A" || role === "link") {
      var text = getVisibleText(el);
      if (text) return 'the "' + text + '" link';
      if (ariaLabel) return 'the "' + ariaLabel + '" link';
      return null;
    }

    if (role === "tab" || role === "menuitem") {
      var text = getVisibleText(el);
      var kind = role === "tab" ? "tab" : "menu item";
      if (text) return 'the "' + text + '" ' + kind;
      if (ariaLabel) return 'the "' + ariaLabel + '" ' + kind;
      return null;
    }

    if (tag === "INPUT" || tag === "TEXTAREA") {
      var label = getLabel(el);
      if (label) return 'the "' + label + '" field';
      var placeholder = el.getAttribute("placeholder") ? el.getAttribute("placeholder").trim() : null;
      if (placeholder) return 'the "' + placeholder + '" field';
      if (ariaLabel) return 'the "' + ariaLabel + '" field';
      var name = el.getAttribute("name");
      if (name) return 'the "' + name + '" field';
      return "the text field";
    }

    if (tag === "SELECT") {
      var label = getLabel(el);
      if (label) return 'the "' + label + '" dropdown';
      if (ariaLabel) return 'the "' + ariaLabel + '" dropdown';
      return "the dropdown";
    }

    if ((tag === "INPUT" && el.type === "checkbox") || role === "checkbox" || role === "switch") {
      var label = getLabel(el);
      if (label) return 'the "' + label + '" checkbox';
      if (ariaLabel) return 'the "' + ariaLabel + '" checkbox';
      return null;
    }

    if (tag === "SUMMARY") {
      var text = getVisibleText(el);
      if (text) return '"' + text + '"';
      return null;
    }

    if (ariaLabel) return '"' + ariaLabel + '"';
    var text = getVisibleText(el);
    if (text) return '"' + text + '"';
    return null;
  }

  function isSensitiveField(el) {
    if (el.type === "password") return true;
    var autocomplete = (el.getAttribute("autocomplete") || "").toLowerCase();
    var sensitiveAutocomplete = [
      "cc-number", "cc-csc", "cc-exp", "cc-exp-month", "cc-exp-year",
      "cc-name", "cc-type", "cc-given-name", "cc-family-name",
      "new-password", "current-password"
    ];
    for (var i = 0; i < sensitiveAutocomplete.length; i++) {
      if (autocomplete.indexOf(sensitiveAutocomplete[i]) !== -1) return true;
    }
    var name = (el.getAttribute("name") || "").toLowerCase();
    var id = (el.getAttribute("id") || "").toLowerCase();
    var combined = name + " " + id;
    if (/card.?number|cvv|cvc|csc|ssn|social.?sec|tax.?id|routing.?num|account.?num/.test(combined)) return true;
    return false;
  }

  function sendStep(step) {
    var truncated = step.length > 200 ? step.slice(0, 197) + "..." : step;
    window.parent.postMessage({ type: "approxima-step", step: truncated }, "*");
  }

  // ── Click capture ────────────────────────────────────────────────────

  document.addEventListener("click", function(e) {
    var el = e.target;
    var tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    var target = findMeaningfulTarget(el);
    if (!target) return;
    var desc = describeElement(target);
    if (!desc) return;
    sendStep("Click " + desc);
  }, true);

  // ── Input capture (on change/blur) ───────────────────────────────────

  var capturedValues = new WeakMap();

  function captureInputValue(el) {
    var value = el.value.trim();
    if (!value) return;
    if (capturedValues.get(el) === value) return;
    capturedValues.set(el, value);
    var desc = describeElement(el);
    if (isSensitiveField(el)) {
      sendStep("Type a value in " + desc);
    } else {
      sendStep('Type "' + value + '" in ' + desc);
    }
  }

  document.addEventListener("change", function(e) {
    var el = e.target;
    var tag = el.tagName;

    if (tag === "SELECT") {
      var value = el.selectedOptions[0] ? el.selectedOptions[0].textContent.trim() : el.value;
      var desc = describeElement(el);
      sendStep('Select "' + value + '" from ' + desc);
      return;
    }

    if (tag === "INPUT") {
      if (el.type === "checkbox" || el.type === "radio") {
        var desc = describeElement(el);
        var action = el.checked ? "Check" : "Uncheck";
        sendStep(action + " " + desc);
        return;
      }
      if (el.type === "file") {
        var desc = describeElement(el);
        sendStep("Upload a file to " + desc);
        return;
      }
      captureInputValue(el);
      return;
    }

    if (tag === "TEXTAREA") {
      captureInputValue(el);
    }
  }, true);

  document.addEventListener("blur", function(e) {
    var el = e.target;
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      captureInputValue(el);
    }
  }, true);

  // ── Navigation capture ───────────────────────────────────────────────

  var lastUrl = location.href;
  var observer = new MutationObserver(function() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      sendStep("Navigate to " + location.pathname);
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    document.addEventListener("DOMContentLoaded", function() {
      observer.observe(document.body, { childList: true, subtree: true });
    });
  }
})();
`;
