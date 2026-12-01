/* inspector-kit 1.3.0 -- click-to-inspect overlay over a frontend map, with tickets.
 *
 * Canonical copy: second-brain/.claude/skills/inspector-mode/assets/inspector-kit.js
 * Each app keeps a byte-identical copy. Do not edit an app's copy. Change this
 * file, bump the version above, and copy it to every app (see SKILL.md).
 *
 * Framework-free. Load it as a <script> or import it for its side effect. It
 * defines window.InspectorKit.create(config) and does nothing until called.
 *
 *   InspectorKit.create({
 *     mapUrl:     "/_frontend-map.json",   // or loadMap: () => Promise<mapDoc>
 *     storageKey: "myapp.inspector.on",    // remembers on/off across reloads
 *     repo:       "my-app repo",           // prompt text; default map meta.repo
 *     button:     "float",                 // "float" | ".css-selector" | Element | false
 *     lazy:       false,                   // true: load the map on first enable
 *     theme:      { accent, bg, fg, muted, border, font, mono, onAccent, error }   // CSS strings
 *     onChange:   function (on) {}         // for an app-owned button
 *     tickets:    { url: "https://host:8793/api/tickets", app: "overwatch", note: "..." }
 *                 // optional: adds "Add ticket", the main action. The request
 *                 // goes to the org ticket log. note: the second part of the "added" message.
 *     -- 1.3.0, all optional --
 *     submit:     "mod-enter"              // default. Cmd+Enter (Ctrl+Enter) files, Enter is a new line.
 *                                          // "enter": the 1.2.0 key (Enter files, Shift+Enter new line). Rewind only.
 *     copyGrep:   true                     // false: no "Copy grep" button
 *     hint:       "click to write a ticket"   // second line of the hover label
 *     anchor:     "pointer-for-large"      // element form at the click point for elements over 50 % of the viewport height
 *     form:       1                        // 2: form markup v2 (close button, label line, hint line, no Cancel, button states)
 *     pageName:   function () {}           // form 2: page name for the feature form ("for {name}")
 *     siteName:   "HQ Observatory"         // form 2: the feature form's place line
 *     focusEl:    Element                  // where focus goes back when a form closes (default: the kit's own button)
 *     onMessage:  function (text, kind) {} // kind on | ok | copy | error. When set, the kit shows no toast.
 *     onOpen:     function (el) {}         // the element form opened for el
 *     onForm:     function (kind) {}       // "element" | "feature" | null (closed)
 *   })  ->  { enable(bool), toggle(), isOn(), requestFeature(anchorEl?), destroy() }
 *
 * 1.2.0: with featureRequests:true in the config (default off), a "✚" button beside the crosshair opens "New feature request". No
 * element is picked. "Add ticket" posts {app, type:"feature", page, request}.
 * 1.3.0 (2026-11-30, org-site design spec projects/org-site/design/inspector-spec-2026-11-30.md):
 *   - Submit key: Cmd+Enter (Ctrl+Enter off a Mac) files in every app. Enter is a new line (Sean, 2026-11-30). submit:"enter" rewinds.
 *   - Escape: when the kit uses the key, it calls preventDefault and stopPropagation, so the page never also gets it.
 *     Order: close an open form, else leave inspect mode. A form catches Escape on all of its parts, also with inspect off.
 *   - A click outside closes the feature form also with inspect off. Forms follow their anchor on scroll and resize.
 *   - Accessibility: role="dialog", aria-labelledby, a label on the text box, aria-pressed on the kit's toggle,
 *     the toast has role="status". Focus goes back on close when it was inside the form.
 *   - The hover box carries data-state="hover|pinned" and data-large (taller than 50 % of the viewport). No visual change without page CSS.
 *   Stable styling contract (pages may style these): .insp-box, .insp-lab, .insp-lab small, .insp-bub, .insp-bub h4,
 *   .insp-bub .kind, .insp-bub .desc, .insp-bub .path, .insp-bub textarea, .insp-bub .row, .insp-bub button,
 *   button.primary, button.ghost, .insp-toast, .insp-btn; form 2 adds .insp-bub button.close, .insp-bub .flabel,
 *   .insp-bub .hint (.hint.err for an error), .insp-bub[data-open] while a form is open. data-inspector-toggle on a page element means "the page keeps
 *   this click in inspect mode" (the kit lets it through and never highlights it).
 *
 * The map is the source of truth (built by the app-map skill). Elements resolve
 * through data-inspect-id. An id in the DOM but missing from the map does not
 * highlight: that is the designed failure, and it means the map has drifted.
 */
(function () {
  "use strict";
  if (window.InspectorKit) return;

  var VERSION = "1.3.0";
  var Z = 2147482000;
  var uid = 0;

  function create(cfg) {
    cfg = cfg || {};
    var t = cfg.theme || {};
    var accent = t.accent || "#eb6834";
    var bg = t.bg || "#fcfcfb", fg = t.fg || "#14140f";
    var muted = t.muted || "#84827a", border = t.border || "#e2e0d9";
    var onAccent = t.onAccent || "#fff";
    var font = t.font || "ui-sans-serif,system-ui,sans-serif";
    var mono = t.mono || "ui-monospace,SFMono-Regular,Menlo,monospace";
    var dark = t.dark !== false && !t.bg;   // follow prefers-color-scheme only on default colours
    var store = cfg.storageKey || "inspector.on";
    var form2 = cfg.form === 2;
    var modEnter = cfg.submit !== "enter";
    var mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
    var keyName = mac ? "⌘↵" : "Ctrl+Enter";
    var pad = form2 ? 16 : 8;   // the forms stay this far inside the viewport
    var n = ++uid;

    var index = null, meta = {}, loading = null;
    var on = false, frame = 0, hovered = null, pinned = null, toastTimer = 0;
    var mx = 0, my = 0;
    var formKind = null, place = null, retFocus = null;

    /* ---------- the map ---------- */

    function fetchMap() {
      if (cfg.loadMap) return Promise.resolve(cfg.loadMap());
      return fetch(cfg.mapUrl || "/_frontend-map.json", { cache: "no-store" })
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
    }
    function loadMap() {
      if (index) return Promise.resolve(index);
      if (!loading) {
        loading = fetchMap().then(function (doc) {
          doc = (doc && doc["default"]) || doc;
          index = {};
          meta = doc.meta || {};
          (doc.nodes || []).forEach(function (n) {
            (n.uiElements || []).forEach(function (e) {
              index[e.id] = { entry: e, file: (e.locate && e.locate.path) || n.file || "", node: n.label };
            });
          });
          return index;
        });
        loading.catch(function () { loading = null; });
      }
      return loading;
    }

    // A data-inspect-id may carry several space-separated ids when one tag is
    // described by more than one map entry. The first id the map knows wins.
    function resolve(el) {
      if (!el || !index) return null;
      var ids = (el.getAttribute("data-inspect-id") || "").split(/\s+/);
      for (var i = 0; i < ids.length; i++) if (index[ids[i]]) return index[ids[i]];
      return null;
    }

    /* ---------- chrome ---------- */

    var css = [
      ".insp-btn{position:fixed;right:14px;bottom:14px;z-index:" + (Z + 1000) + ";width:38px;height:38px;",
      "border-radius:50%;border:1px solid rgba(128,128,128,.45);background:#1a1a19;color:#f6f5ef;",
      "font:16px/38px " + mono + ";text-align:center;cursor:pointer;padding:0;box-shadow:0 2px 10px rgba(0,0,0,.28)}",
      ".insp-btn.insp-req:not([data-slot]){right:60px}",
      ".insp-btn[data-on='1']{background:" + accent + ";color:" + onAccent + ";border-color:" + accent + "}",
      ".insp-btn[data-slot]{position:static;width:auto;height:auto;border:0;background:transparent;",
      "color:inherit;box-shadow:none;font-size:16px;line-height:1;padding:0 6px}",
      ".insp-btn[data-slot][data-on='1']{background:transparent;color:" + accent + "}",
      ".insp-btn:disabled{opacity:.45;cursor:not-allowed}",
      ".insp-box{position:fixed;z-index:" + Z + ";pointer-events:none;display:none;",
      "border:2px solid " + accent + ";background:color-mix(in srgb," + accent + " 12%,transparent);border-radius:3px}",
      ".insp-lab{position:fixed;z-index:" + (Z + 500) + ";pointer-events:none;display:none;max-width:280px;",
      "background:#14140f;color:#f7f6f3;font:500 11px/1.4 " + mono + ";padding:4px 7px;border-radius:3px}",
      ".insp-lab small{display:block;opacity:.7;font-weight:400}",
      ".insp-bub{position:fixed;z-index:" + (Z + 1100) + ";display:none;width:340px;max-width:92vw;box-sizing:border-box;",
      "background:" + bg + ";color:" + fg + ";border:1px solid " + border + ";border-radius:6px;",
      "box-shadow:0 8px 30px rgba(0,0,0,.22);padding:14px;font:14px/1.5 " + font + "}",
      ".insp-bub h4{margin:0;display:flex;justify-content:space-between;gap:12px;align-items:baseline;",
      "font:600 15px/1.2 " + font + "}",
      ".insp-bub .kind{font:400 11px/1 " + mono + ";color:" + muted + ";flex:none}",
      ".insp-bub .desc{margin:6px 0 0;font-size:13px;opacity:.85}",
      ".insp-bub .path{margin:6px 0 0;color:" + muted + ";word-break:break-all;font:400 11px/1.45 " + mono + "}",
      ".insp-bub textarea{width:100%;margin-top:10px;min-height:56px;resize:vertical;box-sizing:border-box;",
      "font:13px/1.5 " + font + ";padding:7px 8px;border-radius:4px;color:inherit;background:transparent;",
      "border:1px solid " + border + "}",
      ".insp-bub textarea:focus{outline:2px solid " + accent + ";outline-offset:1px;border-color:transparent}",
      ".insp-bub .row{display:flex;gap:6px;margin-top:10px;justify-content:flex-end}",
      ".insp-bub button{padding:6px 10px;border-radius:4px;cursor:pointer;border:1px solid " + border + ";",
      "background:transparent;color:inherit;font:600 11px/1.2 " + mono + "}",
      ".insp-bub button.ghost{border-color:transparent;color:" + muted + "}",
      ".insp-bub button.primary{background:" + accent + ";border-color:" + accent + ";color:" + onAccent + "}",
      ".insp-bub button:disabled{cursor:not-allowed}",
      ".insp-bub .flabel{display:block;margin-top:10px;font:400 11px/1.4 " + mono + ";color:" + muted + "}",
      ".insp-bub .flabel+textarea{margin-top:4px}",
      ".insp-bub .hint{margin:4px 0 0;font:400 11px/1.4 " + mono + ";color:" + muted + "}",
      ".insp-bub .hint.err{color:" + (t.error || accent) + "}",
      ".insp-bub button.close{border:0;padding:0 4px;color:" + muted + ";font:400 13px/1 " + mono + "}",
      ".insp-toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:" + (Z + 1200) + ";",
      "background:#14140f;color:#f7f6f3;padding:9px 14px;border-radius:4px;display:none;",
      "box-shadow:0 4px 18px rgba(0,0,0,.3);font:500 12px/1.3 " + mono + "}"
    ];
    if (dark) css.push(
      "@media (prefers-color-scheme:dark){.insp-bub{background:#1a1a19;color:#f6f5ef;border-color:#33322e}",
      ".insp-bub textarea,.insp-bub button{border-color:#33322e}}");
    var style = document.createElement("style");
    style.textContent = css.join("");
    document.head.appendChild(style);

    var made = [style];
    function mk(cls, tag) {
      var e = document.createElement(tag || "div");
      e.className = cls;
      e.setAttribute("data-inspector-ui", "");
      document.body.appendChild(e);
      made.push(e);
      return e;
    }
    var box = mk("insp-box"), lab = mk("insp-lab"), bub = mk("insp-bub"), toast = mk("insp-toast");
    bub.setAttribute("role", "dialog");
    toast.setAttribute("role", "status");

    var btn = null, slot = null;
    if (cfg.button !== false) {
      btn = mk("insp-btn", "button");
      btn.type = "button";
      btn.textContent = "⌖";   // crosshair
      btn.title = "Inspect mode: hover an element, click it to write a ticket";
      btn.setAttribute("aria-label", "Toggle inspect mode");
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute("data-inspector-toggle", "");
      slot = typeof cfg.button === "string" && cfg.button !== "float" ? document.querySelector(cfg.button)
               : (cfg.button && cfg.button.nodeType === 1 ? cfg.button : null);
      if (slot) { slot.appendChild(btn); btn.setAttribute("data-slot", "1"); }
      btn.addEventListener("click", function (ev) { ev.preventDefault(); ev.stopPropagation(); toggle(); }, true);
    }

    var reqBtn = null;
    if (btn && cfg.featureRequests === true) {
      reqBtn = mk("insp-btn insp-req", "button");
      reqBtn.type = "button";
      reqBtn.textContent = "✚";   // heavy plus
      reqBtn.title = "Request a new feature";
      reqBtn.setAttribute("aria-label", "Request a new feature");
      reqBtn.setAttribute("data-inspector-toggle", "");
      if (slot) { slot.appendChild(reqBtn); reqBtn.setAttribute("data-slot", "1"); }
      reqBtn.addEventListener("click", function (ev) { ev.preventDefault(); ev.stopPropagation(); requestFeature(); }, true);
    }

    /* ---------- copying ---------- */

    // Apps are often opened over plain http (tailnet, LAN IP). Browsers turn
    // off navigator.clipboard outside a secure context, so the hidden-textarea
    // route is the fallback. Returns a promise of true/false so the caller can
    // say out loud when a copy failed.
    function copy(text) {
      function legacy() {
        try {
          var ta = document.createElement("textarea");
          ta.value = text;
          ta.setAttribute("readonly", "");
          ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
          document.body.appendChild(ta);
          ta.select();
          ta.setSelectionRange(0, text.length);
          var ok = document.execCommand("copy");
          document.body.removeChild(ta);
          return ok;
        } catch (e) { return false; }
      }
      if (navigator.clipboard && window.isSecureContext) {
        return navigator.clipboard.writeText(text).then(function () { return true; }, legacy);
      }
      return Promise.resolve(legacy());
    }

    // One place for every message. With onMessage set, the page shows it and the toast stays hidden.
    function say(msg, kind) {
      if (cfg.onMessage) { try { cfg.onMessage(msg, kind || "ok"); } catch (e) {} return; }
      toast.textContent = msg;
      toast.style.display = "block";
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { toast.style.display = "none"; }, 2200);
    }

    function composePrompt(hit, note) {
      var e = hit.entry;
      var out = [
        "In " + (cfg.repo || meta.repo || "this repo") + ", the UI element \"" + e.label + "\" (" + e.kind + ").",
        "",
        "What it is: " + (e.description || "(no description in the map)"),
        "Defined in: " + hit.file,
        "Find it with: " + ((e.locate && e.locate.grep) || "(no grep in the map)")
      ];
      if (note && note.trim()) out.push("", "Requested change: " + note.trim());
      return out.join("\n");
    }

    function post(body) {
      return fetch(cfg.tickets.url, {
        method: "POST", mode: "cors", credentials: "omit",
        headers: { "Content-Type": "application/json", "X-Inspector": "1" }, body: JSON.stringify(body)
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw new Error(j.error || ("HTTP " + r.status));
          return j.ticket || "ticket";
        });
      });
    }

    // Tickets (1.1.0). One POST to the org ticket route. The custom header
    // forces a CORS preflight, so only origins the server allows can write.
    function sendTicket(hit, note) {
      var e = hit.entry;
      return post({
        app: cfg.tickets.app, element: e.id, label: e.label, kind: e.kind, file: hit.file,
        grep: (e.locate && e.locate.grep) || "", page: location.pathname, request: note.trim()
      });
    }

    // Feature requests (1.2.0). Same route, no element. The server reads only
    // app, type, page and request.
    function sendFeature(note) {
      return post({ app: cfg.tickets.app, type: "feature", page: location.pathname, request: note.trim() });
    }

    function composeFeaturePrompt(note) {
      return "In " + (cfg.repo || meta.repo || "this repo") + ", on page " + location.pathname +
        ", plan this new feature: " + note.trim();
    }

    /* ---------- hover ---------- */

    function isOurs(el) { return !!(el && el.closest && el.closest("[data-inspector-ui],[data-inspector-toggle]")); }

    function drawBox(el, state) {
      var r = el.getBoundingClientRect();
      box.style.display = "block";
      box.style.left = r.left + "px";
      box.style.top = r.top + "px";
      box.style.width = r.width + "px";
      box.style.height = r.height + "px";
      box.setAttribute("data-state", state);
      if (r.height > innerHeight * 0.5) box.setAttribute("data-large", ""); else box.removeAttribute("data-large");
    }

    function paint() {
      frame = 0;
      if (pinned) { drawBox(pinned, "pinned"); lab.style.display = "none"; return; }
      if (!hovered) {
        box.style.display = "none";
        lab.style.display = "none";
        return;
      }
      drawBox(hovered.el, "hover");
      lab.innerHTML = "";
      lab.appendChild(document.createTextNode(hovered.hit.entry.label));
      var s = document.createElement("small");
      s.textContent = hovered.hit.entry.kind + " · " + (cfg.hint || (cfg.tickets ? "click to write a ticket" : "click to ask Claude"));
      lab.appendChild(s);
      lab.style.display = "block";
      var lr = lab.getBoundingClientRect();
      lab.style.left = Math.min(mx + 14, innerWidth - lr.width - 8) + "px";
      lab.style.top = Math.min(my + 14, innerHeight - lr.height - 8) + "px";
    }

    function onMove(ev) {
      mx = ev.clientX; my = ev.clientY;
      if (pinned) return;   // form open: freeze the highlight
      var el = ev.target.closest && ev.target.closest("[data-inspect-id]");
      if (isOurs(ev.target)) el = null;
      var hit = resolve(el);
      hovered = hit ? { el: el, hit: hit } : null;
      if (!frame) frame = requestAnimationFrame(paint);
    }

    /* ---------- the forms ---------- */

    function button(text, cls, fn) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      if (cls) b.className = cls;
      b.addEventListener("click", fn);
      return b;
    }

    function isSubmit(ev) {
      if (ev.key !== "Enter" || ev.isComposing) return false;
      return modEnter ? (ev.metaKey || ev.ctrlKey) : !ev.shiftKey;
    }

    // Builds the form. kind: "element" | "feature". Returns the parts the caller needs.
    function buildForm(kind, title, explainer, desc, path, label, placeholder, primaryText) {
      bub.innerHTML = "";
      var id = "insp-" + n + "-t";
      var h = document.createElement("h4");
      var nm = document.createElement("span"); nm.textContent = title; nm.id = id;
      h.appendChild(nm);
      if (explainer) { var kd = document.createElement("span"); kd.className = "kind"; kd.textContent = explainer; h.appendChild(kd); }
      bub.setAttribute("aria-labelledby", id);
      var parts = [h];
      if (form2) {
        var x = button("×", "close", function () { closeBubble(true); });
        x.setAttribute("aria-label", "Close");
        h.appendChild(x);
      }
      if (desc != null && (desc || form2)) {
        var d = document.createElement("p"); d.className = "desc"; d.textContent = desc; d.title = desc; parts.push(d);
      }
      var p = document.createElement("p"); p.className = "path"; p.textContent = path; p.title = path; parts.push(p);
      var ta = document.createElement("textarea");
      ta.id = "insp-" + n + "-ta";
      if (form2) {
        var fl = document.createElement("label"); fl.className = "flabel"; fl.htmlFor = ta.id; fl.textContent = label;
        parts.push(fl);
        ta.placeholder = placeholder;
      } else {
        ta.setAttribute("aria-label", label);
        ta.placeholder = placeholder + (cfg.tickets && cfg.tickets.url ? " · " + (modEnter ? keyName : "↵") + " to add" : "");
      }
      parts.push(ta);
      var hint = null;
      if (form2) {
        hint = document.createElement("p"); hint.className = "hint";
        hint.setAttribute("aria-live", "polite");
        hint.textContent = (modEnter ? keyName : "↵") + " " + primaryText + " · Esc close";
        hint._base = hint.textContent;
        parts.push(hint);
      }
      var row = document.createElement("div");
      row.className = "row";
      parts.push(row);
      parts.forEach(function (node) { bub.appendChild(node); });
      return { ta: ta, row: row, hint: hint };
    }

    // An error: form 2 shows it in the hint line and keeps the form open. Form 1 uses the message.
    function fail(f, msg) {
      if (f.hint) { f.hint.textContent = msg; f.hint.classList.add("err"); }
      else say(msg, "error");
    }
    function clearFail(f) {
      if (f.hint && f.hint.classList.contains("err")) { f.hint.textContent = f.hint._base; f.hint.classList.remove("err"); }
    }

    // The primary "Add ticket" with its states (form 2: disabled while empty, "Adding…" while it sends).
    function addTicketButton(f, send, done) {
      var label = "Add ticket", busy = false;
      var b = button(label, "primary", run);
      function sync() { if (form2) b.disabled = busy || !f.ta.value.trim(); }
      function run() {
        if (busy) return;
        if (!f.ta.value.trim()) { fail(f, "Write the request first, then add the ticket"); f.ta.focus(); return; }
        busy = true; sync();
        if (form2) b.textContent = "Adding…";
        send(f.ta.value).then(function (id) {
          busy = false; b.textContent = label;
          f.ta.value = "";
          closeBubble(true);
          say(id + " added · " + done, "ok");
        }, function (err) {
          busy = false; b.textContent = label; sync();
          fail(f, "Ticket not saved · " + err.message + " · your text is still in the form");
        });
      }
      f.ta.addEventListener("input", function () { sync(); clearFail(f); });
      sync();
      return { el: b, run: run };
    }

    function wireKeys(f, primary) {
      f.ta.addEventListener("keydown", function (ev) {
        if (isSubmit(ev)) { ev.preventDefault(); primary(); }
      });
    }

    function openBubble(el, hit, cx, cy) {
      pinned = el;
      var e = hit.entry;
      var hasTickets = !!(cfg.tickets && cfg.tickets.url);
      var f = buildForm("element", e.label, e.kind, form2 ? (e.description || "") : (e.description || ""), hit.file,
        "What should change",
        form2 ? "What should change here" : (hasTickets ? "What should change here? (needed for a ticket)" : "What should Claude change here? (optional)"),
        hasTickets ? "add ticket" : "copy prompt");

      // On a failed copy the form stays open with the text, so nothing is lost.
      function copyPrompt() {
        copy(composePrompt(hit, f.ta.value)).then(function (ok) {
          if (!ok) { fail(f, "Copy blocked · select the text and copy it by hand"); return; }
          closeBubble(true);
          say("Prompt copied · paste it into Claude", "copy");
          // Copying a full prompt means you are done pointing. The next move
          // is pasting, and an armed overlay would block using the app.
          enable(false);
        });
      }
      var primary = copyPrompt;
      if (!form2) f.row.appendChild(button("Cancel", "ghost", function () { closeBubble(true); }));
      if (cfg.copyGrep !== false) {
        f.row.appendChild(button("Copy grep", "", function () {
          copy((e.locate && e.locate.grep) || "").then(function (ok) {
            say(ok ? "grep command copied" : "Copy blocked · select the text and copy it by hand", ok ? "copy" : "error");
          });   // stays on: you may want several
        }));
      }
      if (hasTickets) {
        var a = addTicketButton(f, function (note) { return sendTicket(hit, note); },
          (cfg.tickets.note || "a scheduled agent picks it up"));
        f.row.appendChild(button("Copy prompt", "", copyPrompt));
        f.row.appendChild(a.el);
        primary = a.run;
      } else {
        f.row.appendChild(button("Copy prompt", "primary", copyPrompt));
      }
      wireKeys(f, primary);

      lab.style.display = "none";
      var r = el.getBoundingClientRect();
      var large = cfg.anchor === "pointer-for-large" && r.height > innerHeight * 0.5 && cx != null;
      place = { el: el, dx: large ? cx - r.left : null, dy: large ? cy - r.top : null };
      show("element", f.ta);
      paint();
      if (cfg.onOpen) { try { cfg.onOpen(el); } catch (err) {} }
    }

    // anchorEl (1.3.0): the form opens under it, left edges aligned. No anchor: the 1.2.0 bottom-right place.
    function requestFeature(anchorEl) {
      closeBubble(false);
      var hasTickets = !!(cfg.tickets && cfg.tickets.url);
      var pn = "";
      if (cfg.pageName) { try { pn = cfg.pageName() || ""; } catch (e) {} }
      var f = form2
        ? buildForm("feature", "New feature", pn ? "for " + pn : "", "Adds a feature ticket. A plan comes first, then your yes.",
            cfg.siteName || location.host, "What should the page do", "Describe what it does that it does not do now",
            hasTickets ? "add ticket" : "copy prompt")
        : buildForm("feature", "New feature request", "", null, "page " + location.pathname, "What should the app do",
            "What should the app do that it does not do now?", hasTickets ? "add ticket" : "copy prompt");
      function copyPrompt() {
        if (!f.ta.value.trim()) { fail(f, "Write the feature first"); f.ta.focus(); return; }
        copy(composeFeaturePrompt(f.ta.value)).then(function (ok) {
          if (!ok) { fail(f, "Copy blocked · select the text and copy it by hand"); return; }
          closeBubble(true);
          say("Prompt copied · paste it into Claude", "copy");
        });
      }
      var primary = copyPrompt;
      if (!form2) f.row.appendChild(button("Cancel", "ghost", function () { closeBubble(true); }));
      if (hasTickets) {
        var a = addTicketButton(f, sendFeature, "plan first, then your yes");
        f.row.appendChild(button("Copy prompt", "", copyPrompt));
        f.row.appendChild(a.el);
        primary = a.run;
      } else {
        f.row.appendChild(button("Copy prompt", "primary", copyPrompt));
      }
      wireKeys(f, primary);
      lab.style.display = "none";
      place = { anchor: anchorEl && anchorEl.nodeType === 1 ? anchorEl : null };
      retFocus = place.anchor;
      show("feature", f.ta);
    }

    function position() {
      if (!place || bub.style.display === "none") return;
      var br = bub.getBoundingClientRect(), left, top;
      if (place.el) {
        var r = place.el.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight) { closeBubble(false); return; }   // the element left the screen
        if (place.dx != null) {
          left = r.left + place.dx + 16; top = r.top + place.dy + 16;
        } else {
          left = r.left; top = r.bottom + 8;
          if (top + br.height > innerHeight - pad) top = r.top - br.height - 8;
        }
      } else if (place.anchor) {
        var a = place.anchor.getBoundingClientRect();
        left = a.left; top = a.bottom + 8;
      } else {
        left = innerWidth - br.width - 14; top = innerHeight - br.height - 62;
      }
      bub.style.left = Math.max(pad, Math.min(left, innerWidth - br.width - pad)) + "px";
      bub.style.top = Math.max(pad, Math.min(top, innerHeight - br.height - pad)) + "px";
    }

    function show(kind, ta) {
      formKind = kind;
      bub.style.display = "block";
      bub.setAttribute("data-open", "");
      position();
      if (!followOn) { followOn = true; window.addEventListener("scroll", onFollow, true); window.addEventListener("resize", onFollow, true); }
      document.addEventListener("pointerdown", onOutside, true);
      ta.focus();
      if (cfg.onForm) { try { cfg.onForm(kind); } catch (e) {} }
    }

    var followOn = false, followFrame = 0;
    function onFollow() {
      if (followFrame) return;
      followFrame = requestAnimationFrame(function () { followFrame = 0; position(); if (pinned) paint(); });
    }

    // A pointer press outside the form closes it (also with inspect off). The kit's own
    // controls and page toggles are left alone. With inspect on, onClick then acts on the target.
    function onOutside(ev) {
      if (bub.style.display === "none") return;
      if (bub.contains(ev.target) || isOurs(ev.target)) return;
      closeBubble(false);
    }

    // refocus: put focus back where it was before the form (only when focus is inside the form now).
    function closeBubble(refocus) {
      var hadFocus = bub.contains(document.activeElement);
      var wasOpen = bub.style.display !== "none" && formKind;
      pinned = null;
      place = null;
      formKind = null;
      bub.style.display = "none";
      bub.removeAttribute("data-open");
      document.removeEventListener("pointerdown", onOutside, true);
      if (followOn) { followOn = false; window.removeEventListener("scroll", onFollow, true); window.removeEventListener("resize", onFollow, true); }
      if (!frame) frame = requestAnimationFrame(paint);
      var back = retFocus || cfg.focusEl || btn;
      retFocus = null;
      if (hadFocus && back && back.focus && refocus !== false) { try { back.focus({ preventScroll: true }); } catch (e) {} }
      if (wasOpen && cfg.onForm) { try { cfg.onForm(null); } catch (e) {} }
    }

    // Escape on any part of an open form, with inspect on or off. The page never also gets it.
    bub.addEventListener("keydown", function (ev) {
      if (ev.key !== "Escape") return;
      ev.preventDefault(); ev.stopPropagation();
      closeBubble(true);
    });

    function onClick(ev) {
      if (isOurs(ev.target)) return;
      var el = ev.target.closest && ev.target.closest("[data-inspect-id]");
      var hit = resolve(el);
      // Inspecting must never fire the app's own handlers underneath.
      ev.preventDefault();
      ev.stopPropagation();
      if (!hit) { closeBubble(false); return; }
      hovered = { el: el, hit: hit };
      openBubble(el, hit, ev.clientX, ev.clientY);
    }

    // Escape order: close an open form, else leave inspect mode. The kit uses the key, so the page does not get it.
    function onKey(ev) {
      if (ev.key !== "Escape") return;
      ev.preventDefault(); ev.stopPropagation();
      if (bub.style.display !== "none") { closeBubble(true); return; }
      enable(false);
    }

    function onScroll() { if (!frame) frame = requestAnimationFrame(paint); }

    /* ---------- on/off ---------- */

    function listen(add) {
      var f = add ? "addEventListener" : "removeEventListener";
      document[f]("mousemove", onMove, true);
      document[f]("click", onClick, true);
      document[f]("keydown", onKey, true);
      window[f]("scroll", onScroll, true);
      window[f]("resize", onScroll, true);
    }

    function enable(next) {
      next = !!next;
      if (next === on) return;
      if (next && !index) {
        loadMap().then(function () { enable(true); }, function (err) {
          say("Inspect unavailable · the element map did not load (" + err.message + ")", "error");
        });
        return;
      }
      on = next;
      if (btn) { btn.setAttribute("data-on", on ? "1" : "0"); btn.setAttribute("aria-pressed", on ? "true" : "false"); }
      try { localStorage.setItem(store, on ? "1" : "0"); } catch (e) {}
      listen(on);
      if (on) {
        say("Inspect on · hover an element, click it to " + (cfg.tickets ? "write a ticket" : "compose a prompt"), "on");
      } else {
        if (frame) { cancelAnimationFrame(frame); frame = 0; }
        hovered = null;
        if (formKind === "element") closeBubble(false);
        pinned = null;
        box.style.display = "none";
        lab.style.display = "none";
      }
      if (cfg.onChange) { try { cfg.onChange(on); } catch (e) {} }
    }

    function toggle() { enable(!on); }

    // The toast's hide timer is cleaned up here and nowhere else. In the
    // enable/disable path, an auto-disable right after a toast would cancel
    // that toast's own timer and leave it stuck on screen.
    function onHide() { clearTimeout(toastTimer); }
    window.addEventListener("pagehide", onHide);

    function destroy() {
      enable(false);
      closeBubble(false);
      onHide();
      window.removeEventListener("pagehide", onHide);
      made.forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
    }

    var want = "0";
    try { want = localStorage.getItem(store) || "0"; } catch (e) {}
    if (!cfg.lazy || want === "1") {
      loadMap().then(function () { if (want === "1") enable(true); }, function (err) {
        if (btn) { btn.disabled = true; btn.title = "Inspect unavailable: the element map did not load (" + err.message + ")"; }
      });
    }

    return { enable: enable, toggle: toggle, requestFeature: requestFeature, isOn: function () { return on; }, destroy: destroy };
  }

  window.InspectorKit = { version: VERSION, create: create };
})();
