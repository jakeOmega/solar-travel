// Runs first in each page.  The pages were written for a server, so this answers their requests, and their
// links, from the shell around them.
{
  if (parent === window) location.replace("./");       // opened by itself, as in a new tab
  const { solver, theme, moved, file, outer = parent.document } = parent.shell;
  // for a page shown on top of this one, whose address is not the one to share
  window.shell = { solver, theme, moved() {}, file, outer };

  // ---- requests ----

  const plain = window.fetch.bind(window), open = new Set();
  window.fetch = (address, options = {}) => {
    if (!String(address).startsWith("/api/")) return plain(address, options);
    const { method = "GET", body, signal } = options;
    return new Promise((done, fail) => {
      if (signal?.aborted) return fail(signal.reason);
      const bytes = new TextEncoder();
      let sink, over = false;
      const stream = new ReadableStream({ start(c) { sink = c; }, cancel: () => finish(true) });
      let answer = status => { done(new Response(stream, { status })); answer = () => {}; };
      const give = solver.ask(method, address, body, {
        part(text) {
          if (over) return;
          sink.enqueue(bytes.encode(text));
          if (body && !text.startsWith('{"error":')) answer(200);      // trips show as they are found
        },
        end(status) {
          if (over) return;
          finish();
          sink.close();
          answer(status);
        },
      });
      const finish = unfinished => {
        over = true;
        open.delete(give);
        signal?.removeEventListener("abort", abort);
        if (unfinished) give();
      };
      const abort = () => {
        finish(true);
        sink.error(signal.reason);
        fail(signal.reason);
      };
      open.add(give);
      signal?.addEventListener("abort", abort);
    });
  };
  addEventListener("pagehide", () => { for (const give of open) give(); });

  // ---- files: a page here can't download by itself, but claude.ai can offer the viewer one ----

  const saveFile = async (filename, data) => {
    const downloads = await parent.claude.use("downloads");
    if (!downloads) throw new Error("unavailable");
    await downloads.save({ filename, data });
  };
  Object.defineProperty(window, "saveFile", { get: () => parent.claude?.use ? saveFile : undefined });

  // ---- links and the address ----

  document.addEventListener("click", e => {
    const link = e.target.closest?.("a[href]");
    if (!link) return;
    const to = new URL(link.href);
    if (to.origin === location.origin) {
      if (e.defaultPrevented || link.getAttribute("href").startsWith("#")) return;
      e.preventDefault();
      location.href = file(to.pathname.split("/").pop()) + to.hash;
    } else {
      // claude.ai opens links to other sites from the outer page only, and has already stopped this one
      e.preventDefault();
      const away = outer.createElement("a");
      Object.assign(away, { href: link.href, target: "_blank", rel: "noopener" });
      outer.body.append(away);
      away.click();
      away.remove();
    }
  });
  const replace = history.replaceState.bind(history);
  history.replaceState = (...given) => { replace(...given); moved(location); };
  addEventListener("hashchange", () => moved(location));
  addEventListener("pageshow", () => moved(location));

  // ---- light and dark ----

  const query = "(prefers-color-scheme: dark)", media = window.matchMedia.bind(window);
  const dark = Object.defineProperty(new EventTarget(), "matches", { get: () => theme.dark });
  window.matchMedia = text => text === query ? dark : media(text);
  const rules = [...document.styleSheets].flatMap(s => [...s.cssRules]).filter(r => r.media?.mediaText === query);
  const paint = () => {
    for (const r of rules) r.media.mediaText = theme.dark ? "all" : "not all";
    document.documentElement.style.colorScheme = theme.dark ? "dark" : "light";
  };
  paint();
  const leave = theme.follow(() => { paint(); dark.dispatchEvent(new Event("change")); });
  addEventListener("pagehide", leave);
}
