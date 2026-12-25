// Logarithmic sliders whose ends come from the solver's limits, so they always match the boxes.

export function fitSlider(slide, [lo, hi]) {
  const a = Math.log10(lo), b = Math.log10(hi), ends = slide.parentElement.querySelector(".ends");
  slide.min = a; slide.max = b; slide.step = 0.01;
  ends.replaceChildren();
  for (let k = Math.ceil(a - 1e-9); k <= b + 1e-9; k++) {
    const s = document.createElement("span"), v = 10 ** k;
    s.textContent = v >= 1e6 ? `${v / 1e6}M` : v >= 1000 ? `${v / 1000}k` : String(+v.toPrecision(1));
    s.style.left = `${100 * (k - a) / (b - a)}%`;
    ends.append(s);
  }
}
