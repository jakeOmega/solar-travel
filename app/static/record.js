// Turns the travel-time map's animation into a GIF.
import { Gif, paletteOf } from "./gif.js";

const LEAST_WIDTH = 720, MOST_WIDTH = 1000, MOST_PIXELS = 700000;
const LOOKS = ["fill", "stroke", "stroke-width", "stroke-dasharray", "stroke-linejoin", "stroke-linecap", "opacity", "font-size", "font-weight", "font-family", "text-anchor", "paint-order"];

/** An SVG on the page as an image that needs none of the page's style sheets. */
function still(svg, width, height) {
  const copy = svg.cloneNode(true), from = [svg, ...svg.querySelectorAll("*")], to = [copy, ...copy.querySelectorAll("*")];
  from.forEach((e, i) => {
    const style = getComputedStyle(e);
    to[i].setAttribute("style", LOOKS.map(k => `${k}:${style.getPropertyValue(k)}`).join(";"));
  });
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("viewBox", `0 0 ${svg.clientWidth} ${svg.clientHeight}`);
  copy.setAttribute("width", width);
  copy.setAttribute("height", height);
  return new Promise((done, fail) => {
    const image = new Image();
    image.onload = () => done(image);
    image.onerror = () => fail(new Error("the browser couldn't draw the map"));
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(copy));
  });
}

/**
 * svg: the map.  times: [{ at, ms }], places in the animation and how long each stays.  show(at): draws one, and returns the
 * words over it: { date, notes: [], title, scale }.  tell(share): progress.  signal: gives up.
 */
export async function record({ svg, times, show, tell, signal }) {
  const w = svg.clientWidth, h = svg.clientHeight;
  const scale = Math.min(Math.min(MOST_WIDTH, Math.max(LEAST_WIDTH, w)) / w, Math.sqrt(MOST_PIXELS / (w * h)));
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(w * scale), height: Math.round(h * scale) });
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const picture = async at => {
    const words = show(at), image = await still(svg, canvas.width, canvas.height);
    signal.throwIfAborted();
    const css = getComputedStyle(document.documentElement), color = name => css.getPropertyValue(name).trim(), font = css.fontFamily;
    ctx.fillStyle = color("--bg");
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const write = (text, x, y, size, name, align, weight = 400) => {
      ctx.font = `${weight} ${size}px ${font}`;
      ctx.textAlign = align;
      ctx.lineWidth = 4;
      ctx.lineJoin = "round";
      ctx.strokeStyle = color("--bg");
      ctx.fillStyle = color(name);
      ctx.strokeText(text, x, y, w - 24);
      ctx.fillText(text, x, y, w - 24);
    };
    write(words.date, w - 12, 28, 22, "--ink", "right", 650);
    words.notes.forEach(({ text, color }, i) => write(text, w - 12, 48 + 18 * i, 13.5, color, "right"));
    write(words.title, 12, h - 30, 13.5, "--ink", "left", 600);
    write(words.scale, 12, h - 12, 13, "--soft", "left");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  const samples = [];
  for (let i = 0; i < 6; i++) samples.push(await picture(times[Math.round(i * (times.length - 1) / 5)].at));
  const gif = new Gif(canvas.width, canvas.height, paletteOf(samples));
  for (const [i, { at, ms }] of times.entries()) {
    gif.add(await picture(at), ms);
    tell((i + 1) / times.length);
  }
  return gif.blob();
}
