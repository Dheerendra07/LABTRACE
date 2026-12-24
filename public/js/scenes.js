// Small drawings that show what LABTRACE does. One thread runs through all of them.
import { s } from "./core.js";

const path = (d, name, extra) => s("path", { d, class: name, ...extra });
const thread = (d) => path(d, "thread", { pathLength: 1 });
const dot = (cx, cy, name = "dot", r = 5) => s("circle", { cx, cy, r, class: name });
/** A sheet of paper with lines of writing; `marked` lines are highlighted. */
const page = (x, y, w, h, turn, widths, { marked = [], kind = "sheet-a" } = {}) => s("g", { transform: `rotate(${turn} ${x + w / 2} ${y + h / 2})` },
  s("rect", { x, y, width: w, height: h, rx: 9, class: kind }),
  widths.map((width, i) => { const at = y + 20 + i * 15; const d = `M${x + 15} ${at}h${(w - 30) * width}`; return [marked.includes(i) && path(d, "mark"), path(d, "words")]; }));
const flask = (x, y) => s("g", { transform: `translate(${x} ${y})` }, path("M-7 50L-13 68a8 8 0 0 0 7.500 11h37a8 8 0 0 0 7.500-11L33 50z", "liquid"), path("M2 0h22M6 0v26L-13 68a8 8 0 0 0 7.500 11h37a8 8 0 0 0 7.500-11L20 26V0", "line"));
const sprout = (x, y) => s("g", { class: "later" }, path(`M${x} ${y}v-30`, "line"), path(`M${x} ${y - 16}c-17 1-24-8-25-21 15 0 25 7 25 21z`, "leaf"), path(`M${x} ${y - 24}c0-14 8-22 23-23 1 14-7 23-23 23z`, "leaf"));

const SCENES = {
  gather: () => [
    page(34, 34, 86, 112, -6, [.9, 1, .7, 1, .5], { marked: [2] }), page(136, 24, 82, 104, 4, [.6, .9, .8, .4], { kind: "sheet-b" }), flask(258, 46),
    thread("M78 152C86 206 152 202 178 136C194 192 246 196 268 132"), dot(78, 152), dot(178, 136), dot(268, 132)],
  deadEnd: () => [
    path("M104 172C150 172 150 78 196 78", "faint"), path("M208 60v36", "stop"), page(222, 34, 98, 62, 3, [1, .6], { marked: [0] }),
    thread("M22 172H296"), dot(22, 172), dot(104, 172), sprout(296, 172)],
  fray: () => [
    page(32, 40, 98, 128, -4, [.9, 1, .8, 1, .6, .9]), path("M50 146L112 62", "stop"),
    thread("M134 108C146 116 154 100 168 108"), path("M168 108l9-7M168 108l11 1M168 108l8 8", "line"), path("M190 108C196 104 202 110 210 106", "faint"),
    page(210, 70, 106, 74, 3, [1, .8, .5]), s("g", { class: "later" }, dot(314, 72, "clay", 11), s("path", { d: "M314 66.500v6M314 77h.01", stroke: "var(--surface)", "stroke-width": 2.6, "stroke-linecap": "round" }))],
  answer: () => [
    s("rect", { x: 128, y: 14, width: 186, height: 40, rx: 20, class: "sheet-b" }), path("M148 34h118", "words"),
    page(26, 72, 208, 76, 0, [1, .82, .5], { marked: [1] }), page(222, 104, 92, 102, 5, [.9, 1, .7, .9], { marked: [2] }),
    dot(178, 107), thread("M178 107C200 107 176 176 236 152"), dot(238, 151)]
};
export const scene = (name) => s("svg", { class: "scene", viewBox: "0 0 340 220", "aria-hidden": "true" }, SCENES[name]());
