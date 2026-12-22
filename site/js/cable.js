// The tail of the last letter of "Patchbay" is a cable, plugged into the jack of the current page, as
// in the launcher (crates/launcher/src/screens.rs). Without this script the letter is an ordinary one.
// It is no module, so that it runs before the page is shown.
(() => {
  "use strict";
  const WIDTH = 2.8;
  const PLACE = "patchbay.jack";
  const bar = document.querySelector(".bar-inner");
  const letter = bar?.querySelector(".wordmark .y");
  if (!letter) return;
  const jacks = [...bar.querySelectorAll(".tab .jack")];
  const current = jacks.findIndex((jack) => jack.closest("[aria-current]"));

  const add = (parent, tag, attributes) => {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    parent.append(element);
    return element;
  };
  const svg = add(bar, "svg", { class: "cable", "aria-hidden": "true" });
  const defs = add(svg, "defs", {});
  // White like the other letters at the top, and a cable from the tail on.
  const colour = add(defs, "linearGradient", { id: "cable-colour", gradientUnits: "userSpaceOnUse", x1: 0, x2: 0 });
  add(colour, "stop", { offset: 0, class: "cable-letter" });
  add(colour, "stop", { offset: 1, class: "cable-end" });
  // Both strokes are longer than the letter and cut off, to end as level as the others.
  const clip = add(add(defs, "clipPath", { id: "cable-clip" }), "rect", { width: 9999, height: 999 });
  const strokes = add(svg, "g", { "clip-path": "url(#cable-clip)", fill: "none", "stroke-width": WIDTH });
  const short = add(strokes, "path", { class: "cable-short" });
  const long = add(strokes, "path", { stroke: "url(#cable-colour)", "stroke-linejoin": "round" });
  const plug = add(svg, "rect", { class: "cable-plug", width: 7, height: 8, rx: 2 });
  bar.classList.add("has-cable");

  /** Where the ink of the letter is, seen from the corner of the bar. */
  function ink(origin) {
    const place = letter.getBoundingClientRect();
    const style = getComputedStyle(letter);
    const pen = document.createElement("canvas").getContext("2d");
    pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const size = pen.measureText("y");
    const base = place.top - origin.top + (place.height - size.fontBoundingBoxAscent - size.fontBoundingBoxDescent) / 2 + size.fontBoundingBoxAscent;
    const left = place.left - origin.left - size.actualBoundingBoxLeft;
    return {
      left,
      right: left + size.actualBoundingBoxLeft + size.actualBoundingBoxRight,
      top: base - size.actualBoundingBoxAscent,
      bottom: base + size.actualBoundingBoxDescent,
    };
  }

  /** `lift` is how far the plug is out of the jack. */
  function draw(target, lift = 0) {
    const origin = bar.getBoundingClientRect();
    const y = ink(origin);
    const height = y.bottom - y.top;
    const [left, right, middle] = [y.left + WIDTH / 2, y.right - WIDTH / 2, (y.left + y.right) / 2];
    const meeting = y.top + height * 0.7;
    const long_ = { x: middle - right, y: meeting - y.top };
    const length = Math.hypot(long_.x, long_.y);
    const along = { x: long_.x / length, y: long_.y / length };
    const tail = { x: middle + (along.x * (y.bottom - meeting)) / along.y, y: y.bottom };

    colour.setAttribute("y1", (y.top + y.bottom) / 2);
    colour.setAttribute("y2", y.bottom);
    clip.setAttribute("x", 0);
    clip.setAttribute("y", y.top);
    const beyond = 4;
    const other = { x: middle - left, y: meeting - y.top };
    const slope = beyond / Math.hypot(other.x, other.y);
    short.setAttribute("d", `M${left - other.x * slope} ${y.top - other.y * slope}L${middle} ${meeting}`);
    const start = `M${right - along.x * beyond} ${y.top - along.y * beyond}L${tail.x} ${tail.y}`;
    const down = { x: tail.x + along.x * 9, y: tail.y + along.y * 9 };

    if (!target) {
      // The page that does not exist: the cable hangs from the letter and leads nowhere.
      const first = place(jacks[0]).top;
      const end = { x: tail.x + 26, y: first > y.bottom ? first - 4 : origin.height - 5 };
      long.setAttribute("d", `${start}C${down.x} ${down.y} ${tail.x - 6} ${end.y} ${tail.x + 7} ${end.y}S${end.x - 6} ${end.y - 8} ${end.x} ${end.y - 8}`);
      plug.setAttribute("transform", `translate(${end.x + 4} ${end.y - 8}) rotate(90) translate(-3.5 -4)`);
      return;
    }
    const isBelow = target.top > y.bottom;
    // The cable turns the same way whatever it is plugged into.
    const low = isBelow ? (y.bottom + target.top) / 2 + 2 : origin.height - 4;
    const to = { x: target.x, y: isBelow ? target.top - lift : target.bottom + lift };
    if (isBelow && to.x < tail.x) {
      const bend = Math.min(tail.x - 14, to.x + 14);
      long.setAttribute("d", `${start}C${down.x} ${down.y} ${tail.x - 8} ${low} ${tail.x - 14} ${low}L${bend} ${low}C${to.x + 4} ${low} ${to.x} ${low + 1} ${to.x} ${to.y}`);
    } else {
      const turned = tail.x + 15;
      const bend = Math.max(turned, to.x - 30);
      const near = isBelow ? low + 1 : low - 2;
      long.setAttribute("d", `${start}C${down.x} ${down.y} ${turned - 11} ${low} ${turned} ${low}L${bend} ${low}C${to.x - 9} ${low} ${to.x} ${near} ${to.x} ${to.y}`);
    }
    plug.setAttribute("transform", `translate(${to.x - 3.5} ${isBelow ? to.y - 6 : to.y - 2})`);
  }

  function place(jack) {
    if (!jack) return null;
    const origin = bar.getBoundingClientRect();
    const box = jack.getBoundingClientRect();
    return { x: box.left - origin.left + box.width / 2, top: box.top - origin.top, bottom: box.bottom - origin.top };
  }

  let isMoving = false;

  /** On the way from another page, the plug is pulled out there and put in here. */
  function move(from) {
    isMoving = true;
    const began = performance.now();
    const step = (now) => {
      const part = Math.min(1, (now - began) / 380);
      const eased = part < 0.5 ? 4 * part ** 3 : 1 - (2 - 2 * part) ** 3 / 2;
      const [a, b] = [place(jacks[from]), place(jacks[current])];
      const between = { x: a.x + (b.x - a.x) * eased, top: b.top, bottom: b.bottom };
      draw(between, Math.sin(Math.PI * part) * 7);
      isMoving = part < 1;
      if (isMoving) requestAnimationFrame(step);
    };
    step(began);
  }

  let before = -1;
  try {
    before = Number(sessionStorage.getItem(PLACE) ?? -1);
    if (current >= 0) sessionStorage.setItem(PLACE, current);
  } catch {
    // Storage is forbidden. Then the plug is simply in its place.
  }
  const isCalm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (current >= 0 && jacks[before] && before !== current && !isCalm) move(before);
  else draw(place(jacks[current]));
  // Also after the fonts or the size of the text have changed.
  new ResizeObserver(() => isMoving || draw(place(jacks[current]))).observe(bar);
})();
