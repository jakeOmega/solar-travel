// Shows one trip in the planner on top of the page, which stays as it was for when the planner is closed.
import { add } from "./common.js";

/** trip: what follows # in the planner's address, title and note: what the trip is.  The browser's Back button closes it too. */
export function openRoute(trip, title, note) {
  const box = add(document.body, "dialog"), bar = add(box, "div", null, "routebar"), words = add(bar, "p");
  box.id = "route";
  box.setAttribute("aria-label", title);
  add(words, "b", title);
  add(words, "span", note);
  const close = add(bar, "button", "Back to the map"), page = document.createElement("iframe");
  close.type = "button";
  close.onclick = () => box.close();
  page.id = "route-page"; page.title = `${title} in the trip planner`; page.src = (window.shell?.file("") ?? "./") + "#" + trip;      // the web version has the planner under another name
  box.append(page);
  history.pushState({ route: true }, "");
  const back = () => box.close();
  addEventListener("popstate", back);
  box.addEventListener("close", () => {
    removeEventListener("popstate", back);
    box.remove();
    if (history.state?.route) history.back();
  });
  box.showModal();
}
