// Draws the README's pictures into docs/images/, each in light and dark and for a wide and a narrow screen.
//
// Their numbers are the README's own: the line of the broken join under "What you get", the table of the three questions,
// and the comment on a pull request, which tests compare with what a run writes. So a picture is changed by changing the
// README, and test/readme.test.ts fails while the files are not what this script draws.
//
// Each picture has a background of its own: npm's page is light whatever the reader's system is, and would show the dark
// one on white. The text is set in the reader's fonts, so every line leaves room for the widest of them.
// Not in the package; typecheck reads it.
//
//   node scripts/readme-images.mjs

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans',Helvetica,Arial,sans-serif";
const MONO = "ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace";

/** GitHub's own surfaces and inks, and a blue and a red told apart by every kind of color vision on both. */
const THEMES = {
  light: { card: "#f6f8fa", panel: "#ffffff", border: "#d1d9e0", ink: "#1f2328", muted: "#59636e", blue: "#257de0", red: "#dc3c3d" },
  dark: { card: "#151b23", panel: "#0d1117", border: "#3d444d", ink: "#f0f6fc", muted: "#9198a1", blue: "#338ced", red: "#dc3c3d" },
};

/** @typedef {typeof THEMES.light} Theme */

const escape = (/** @type {string} */ s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * One line of text, its baseline at y.
 * @param {number} x @param {number} y @param {string} words
 * @param {{ fill: string, size?: number, weight?: number, mono?: boolean, anchor?: string }} style
 */
const text = (x, y, words, { fill, size = 13, weight = 400, mono = false, anchor = "start" }) =>
  `<text x="${x}" y="${y}" fill="${fill}" font-family="${mono ? MONO : SANS}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${escape(words)}</text>`;

/** @param {number} x @param {number} y @param {number} w @param {number} h @param {string} attributes */
const rect = (x, y, w, h, attributes) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" ${attributes}/>`;

/** @param {Theme} c */
const panel = (c, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) =>
  rect(x + 0.5, y + 0.5, w - 1, h - 1, `rx="8" fill="${c.panel}" stroke="${c.border}"`);

/** An arrow from one point to another, along x or along y. */
const arrow = (/** @type {string} */ color, /** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ x2, /** @type {number} */ y2) => {
  const [dx, dy] = [Math.sign(x2 - x1), Math.sign(y2 - y1)];
  const wing = (/** @type {number} */ side) => `${x2 - dx * 6 + dy * side * 5} ${y2 - dy * 6 + dx * side * 5}`;
  return `<path d="M${x1} ${y1}L${x2} ${y2}M${wing(1)}L${x2} ${y2}L${wing(-1)}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`;
};

/** Words broken into lines of at most `columns` characters, the first one shorter by `taken`. */
function wrap(/** @type {string} */ words, /** @type {number} */ columns, taken = 0) {
  /** @type {string[]} */
  const lines = [];
  let line = "";
  for (const word of words.split(" ")) {
    const room = columns - (lines.length === 0 ? taken : 0);
    if (line !== "" && line.length + 1 + word.length > room) {
      lines.push(line);
      line = word;
    } else line = line === "" ? word : `${line} ${word}`;
  }
  return [...lines, line];
}

/** The join the README shows as broken, from its line under "What you get", and the numbers in that line. */
export function brokenJoin(/** @type {string} */ readme) {
  const line = /^> - \*\*BROKEN\*\* (.+)$/m.exec(readme)?.[1];
  if (line === undefined) throw new Error("README.md shows no broken join");
  const parts = /^(\w+)\.(\w+) -> (\w+)\.(\w+): ([\d.]+)% match \((\d+) of (\d+) sampled\), (\d+) orphans/.exec(line);
  if (parts === null) throw new Error(`README.md's broken join is not a line this script can draw: ${line}`);
  const [, from, column, to, key, rate, hits, total, orphans] = /** @type {string[]} */ (/** @type {unknown} */ (parts));
  return { line, from: from ?? "", column: column ?? "", to: to ?? "", key: key ?? "", rate: rate ?? "", hits: Number(hits), total: Number(total), orphans: Number(orphans) };
}

/** What the schema says: two tables, and a join nobody declared. */
function schemaPanel(/** @type {Theme} */ c, /** @type {ReturnType<typeof brokenJoin>} */ join, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) {
  const table = 104;
  const row = 20;
  const top = y + 16;
  const left = x + 14;
  const right = x + w - 14 - table;
  const card = (/** @type {number} */ at, /** @type {string} */ name, /** @type {string[]} */ columns, /** @type {number} */ marked) => [
    rect(at + 0.5, top + 0.5, table - 1, 32 + row * columns.length, `rx="6" fill="${c.card}" stroke="${c.border}"`),
    text(at + 9, top + 18, name, { fill: c.ink, size: 12.5, weight: 600, mono: true }),
    `<path d="M${at + 0.5} ${top + 26.5}h${table - 1}" stroke="${c.border}"/>`,
    ...columns.map((column, i) => text(at + 9, top + 41 + row * i, column, { fill: i === marked ? c.ink : c.muted, size: 12, weight: i === marked ? 600 : 400, mono: true })),
  ];
  const [y1, y2] = [top + 37 + row, top + 37];
  const middle = (left + table + right) / 2;
  return [
    panel(c, x, y, w, h),
    ...card(left, join.from, ["id", join.column, "status", "total_cents"], 1),
    ...card(right, join.to, [join.key, "full_name", "email", "country"], 0),
    `<path d="M${left + table} ${y1}H${middle}V${y2}H${right}" fill="none" stroke="${c.blue}" stroke-width="1.5" stroke-dasharray="4 3"/>`,
    `<circle cx="${left + table}" cy="${y1}" r="3.5" fill="${c.blue}"/><circle cx="${right}" cy="${y2}" r="3.5" fill="${c.blue}"/>`,
    text(x + 14, y + h - 34, "The names look like a join.", { fill: c.muted }),
    text(x + 14, y + h - 15, "No foreign key declares it.", { fill: c.muted }),
  ];
}

/** What the rows say: the share that matches, as a number and as a bar. */
function rowsPanel(/** @type {Theme} */ c, /** @type {ReturnType<typeof brokenJoin>} */ join, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) {
  const left = x + 14;
  const width = w - 28;
  const matching = Math.round((width - 2) * (join.hits / join.total));
  const bar = y + 86;
  const key = bar + 32;
  const half = left + Math.round(width / 2);
  return [
    panel(c, x, y, w, h),
    text(left - 2, y + 58, `${join.rate}%`, { fill: c.ink, size: 44, weight: 600 }),
    `<path d="M${left + 4} ${bar}h${matching - 4}v8h${-(matching - 4)}a4 4 0 0 1 0 -8z" fill="${c.blue}"/>`,
    `<path d="M${left + matching + 2} ${bar}h${width - matching - 2 - 4}a4 4 0 0 1 0 8h${-(width - matching - 2 - 4)}z" fill="${c.red}"/>`,
    rect(left, key - 9, 9, 9, `rx="2" fill="${c.blue}"`),
    text(left + 15, key, `${join.hits} match`, { fill: c.ink }),
    rect(half, key - 9, 9, 9, `rx="2" fill="${c.red}"`),
    text(half + 15, key, `${join.orphans} do not`, { fill: c.ink }),
    text(left, y + h - 34, `${join.orphans} of ${join.total} ${join.from} point at`, { fill: c.muted }),
    text(left, y + h - 15, `${join.to} that are not there.`, { fill: c.muted }),
  ];
}

/** What the agent reads: the join's line in the table's file, as the run wrote it. */
function filePanel(/** @type {Theme} */ c, /** @type {ReturnType<typeof brokenJoin>} */ join, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ columns) {
  const left = x + 14;
  const size = 11.5;
  const advance = size * 0.62;
  const pill = Math.ceil("BROKEN".length * advance) + 10;
  const taken = Math.ceil((pill + 6) / advance);
  const lines = wrap(join.line, columns, taken);
  const top = y + 52;
  return [
    panel(c, x, y, w, h),
    text(left, y + 21, `context/tables/${join.from}.md`, { fill: c.muted, size, mono: true }),
    `<path d="M${x + 0.5} ${y + 32.5}h${w - 1}" stroke="${c.border}"/>`,
    rect(left, top - 12, pill, 16, `rx="4" fill="${c.red}"`),
    text(left + pill / 2, top, "BROKEN", { fill: "#ffffff", size, weight: 700, mono: true, anchor: "middle" }),
    ...lines.map((line, i) => text(i === 0 ? left + pill + 6 : left, top + 18 * i, line, { fill: c.ink, size, mono: true })),
  ];
}

const svg = (/** @type {Theme} */ c, /** @type {number} */ w, /** @type {number} */ h, /** @type {string[]} */ parts) =>
  [`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">`, rect(0.5, 0.5, w - 1, h - 1, `rx="12" fill="${c.card}" stroke="${c.border}"`), ...parts, "</svg>", ""].join("\n");

const TITLES = ["Your schema says", "Your rows say", "Your agent reads"];

function joinWide(/** @type {Theme} */ c, /** @type {ReturnType<typeof brokenJoin>} */ join) {
  const [w, gap, top, h] = [264, 32, 50, 204];
  const at = (/** @type {number} */ i) => 20 + i * (w + gap);
  return svg(c, 896, top + h + 20, [
    ...TITLES.map((title, i) => text(at(i), 34, title, { fill: c.ink, size: 15, weight: 600 })),
    ...schemaPanel(c, join, at(0), top, w, h),
    ...rowsPanel(c, join, at(1), top, w, h),
    ...filePanel(c, join, at(2), top, w, h, 33),
    ...[1, 2].map((i) => arrow(c.muted, at(i) - gap + 7, top + h / 2, at(i) - 7, top + h / 2)),
  ]);
}

function joinNarrow(/** @type {Theme} */ c, /** @type {ReturnType<typeof brokenJoin>} */ join) {
  const [x, w] = [16, 368];
  const heights = [196, 190, 152];
  const tops = heights.map((_, i) => 46 + heights.slice(0, i).reduce((sum, h) => sum + h + 60, 0));
  const [first, second, third] = /** @type {[number, number, number]} */ (/** @type {unknown} */ (tops));
  return svg(c, 400, third + (heights[2] ?? 0) + 16, [
    ...TITLES.map((title, i) => text(x, (tops[i] ?? 0) - 14, title, { fill: c.ink, size: 15, weight: 600 })),
    ...schemaPanel(c, join, x, first, w, heights[0] ?? 0),
    ...rowsPanel(c, join, x, second, w, heights[1] ?? 0),
    ...filePanel(c, join, x, third, w, heights[2] ?? 0, 46),
    ...[second, third].map((top) => arrow(c.muted, 200, top - 50, 200, top - 12)),
  ]);
}

/** What stays with the reader and what crosses to a model: the cards on both sides of that line. A line after a * is stressed. */
function card(/** @type {Theme} */ c, /** @type {string} */ title, /** @type {string[]} */ lines, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) {
  return [
    panel(c, x, y, w, h),
    text(x + 14, y + 25, title, { fill: c.ink, size: 14, weight: 600 }),
    ...lines.flatMap((line, i) => {
      const strong = line.startsWith("*");
      return line === "" ? [] : [text(x + 14, y + 47 + 18 * i, strong ? line.slice(1) : line, { fill: strong ? c.ink : c.muted, weight: strong ? 600 : 400 })];
    }),
  ];
}

/** Two arrows side by side, one each way. */
const both = (/** @type {string} */ color, /** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ x2, /** @type {number} */ y2) => {
  const [dx, dy] = x1 === x2 ? [7, 0] : [0, 7];
  return arrow(color, x1 - dx, y1 - dy, x2 - dx, y2 - dy) + arrow(color, x2 + dx, y2 + dy, x1 + dx, y1 + dy);
};

const zone = (/** @type {Theme} */ c, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) => [
  rect(x, y, w, h, `rx="10" fill="none" stroke="${c.blue}" stroke-width="1.5" stroke-dasharray="6 4"`),
  text(x + 16, y + 26, "Stays with you", { fill: c.ink, size: 15, weight: 600 }),
];

const LEAVES = "Leaves your machine";
const TOOL = ["Runs on your machine. No", "server of ours, no account,", "no telemetry.", "", "Asks the model what to", "measure, then measures it", "on your rows with SQL."];

function flowWide(/** @type {Theme} */ c) {
  return svg(c, 896, 290, [
    ...zone(c, 20, 20, 558, 250),
    ...card(c, "Your Postgres database", ["Read-only queries,", "each one rolled back."], 36, 60, 222, 90),
    ...card(c, "context/ in your repository", ["Every claim, its numbers", "and the query behind them."], 36, 164, 222, 90),
    ...card(c, "dbtruth", TOOL, 338, 60, 224, 194),
    ...card(c, "The model", ["The Anthropic API with", "your key, or your own", "coding agent.", "", "Gets names, types, keys,", "statistics and results.", "*No row and no value,", "*unless you ask for it."], 654, 60, 222, 210),
    text(654, 46, LEAVES, { fill: c.ink, size: 15, weight: 600 }),
    both(c.muted, 267, 105, 329, 105),
    arrow(c.muted, 329, 209, 267, 209),
    both(c.muted, 571, 157, 645, 157),
  ]);
}

function flowNarrow(/** @type {Theme} */ c) {
  return svg(c, 400, 576, [
    ...zone(c, 14, 14, 372, 324),
    ...card(c, "Your database", ["Postgres. Read-", "only queries, each", "one rolled back."], 28, 52, 164, 112),
    ...card(c, "context/", ["In your repository:", "every claim, its", "numbers, its query."], 208, 52, 164, 112),
    ...card(c, "dbtruth", ["Runs on your machine. No server of ours,", "no account, no telemetry. Asks the model", "what to measure, then measures it on your", "rows with SQL."], 28, 208, 344, 116),
    both(c.muted, 110, 170, 110, 202),
    arrow(c.muted, 290, 202, 290, 170),
    both(c.muted, 290, 330, 290, 392),
    text(28, 384, LEAVES, { fill: c.ink, size: 15, weight: 600 }),
    ...card(c, "The model", ["The Anthropic API with your key, or your", "own coding agent.", "", "Gets names, types, keys, statistics and", "results.", "*No row and no value, unless you ask for it."], 28, 398, 344, 160),
  ]);
}

/** @typedef {(c: Theme, x: number, y: number, w: number, h: number) => string[]} Draw */

/** Three panels under their titles, an arrow from each to the next: side by side, as the first picture's are. */
function threeWide(/** @type {Theme} */ c, /** @type {string[]} */ titles, /** @type {Draw[]} */ panels, /** @type {number} */ h, arrows = true) {
  const [w, gap, top] = [264, 32, 50];
  const at = (/** @type {number} */ i) => 20 + i * (w + gap);
  return svg(c, 896, top + h + 20, [
    ...titles.map((title, i) => text(at(i), 34, title, { fill: c.ink, size: 15, weight: 600 })),
    ...panels.flatMap((draw, i) => draw(c, at(i), top, w, h)),
    ...(arrows ? [1, 2].map((i) => arrow(c.muted, at(i) - gap + 7, top + h / 2, at(i) - 7, top + h / 2)) : []),
  ]);
}

/** The same three, one under the other. */
function threeNarrow(/** @type {Theme} */ c, /** @type {string[]} */ titles, /** @type {Draw[]} */ panels, /** @type {number} */ h, arrows = true) {
  const [x, w, between] = [16, 368, arrows ? 60 : 46];
  const at = (/** @type {number} */ i) => 46 + i * (h + between);
  return svg(c, 400, at(2) + h + 16, [
    ...titles.map((title, i) => text(x, at(i) - 14, title, { fill: c.ink, size: 15, weight: 600 })),
    ...panels.flatMap((draw, i) => draw(c, x, at(i), w, h)),
    ...(arrows ? [1, 2].map((i) => arrow(c.muted, 200, at(i) - 50, 200, at(i) - 12)) : []),
  ]);
}

/** The questions of the README's comparison, each with the number both sides of the table give in bold. */
export function answers(/** @type {string} */ readme) {
  const rows = [...readme.matchAll(/^\| (How many (\w+) [^|]*\?) \| ([^|]*) \| ([^|]*) \|$/gm)].map(([, question = "", things = "", without = "", withIt = ""]) => {
    const [guessed, measured] = [without, withIt].map((cell) => Number(/\*\*(\d+)\*\*/.exec(cell)?.[1] ?? NaN));
    return { question, things, guessed: guessed ?? NaN, measured: measured ?? NaN };
  });
  if (rows.length !== 3 || rows.some(({ guessed, measured }) => !(guessed < measured))) throw new Error("README.md's comparison is not three questions with a smaller and a larger number in bold");
  return rows;
}

/** One question, and how much of the answer each side finds: what is missing is an empty, dashed part of the bar. */
const answerPanel = (/** @type {ReturnType<typeof answers>[number]} */ { things, guessed, measured }) => /** @type {Draw} */ ((c, x, y, w, h) => {
  const [left, bar] = [x + 14, x + 90];
  const width = w - 14 - 90;
  const found = Math.round(width * (guessed / measured));
  const start = found === 0 ? bar : bar + found + 2;
  return [
    panel(c, x, y, w, h),
    text(left, y + 25, "Guessed from the names", { fill: c.muted }),
    text(left, y + 60, String(guessed), { fill: c.ink, size: 32, weight: 600 }),
    ...(found === 0 ? [] : [rect(bar, y + 42, found, 14, `rx="3" fill="${c.blue}"`)]),
    rect(start + 0.75, y + 42.75, bar + width - start - 1.5, 12.5, `rx="3" fill="none" stroke="${c.red}" stroke-width="1.5" stroke-dasharray="4 3"`),
    text(left, y + 84, `${measured - guessed} ${things} missing, and no error`, { fill: c.ink, weight: 600 }),
    `<path d="M${x + 0.5} ${y + 100.5}h${w - 1}" stroke="${c.border}"/>`,
    text(left, y + 125, "After reading context/", { fill: c.muted }),
    text(left, y + 160, String(measured), { fill: c.ink, size: 32, weight: 600 }),
    rect(bar, y + 142, width, 14, `rx="3" fill="${c.blue}"`),
  ];
});

const ASKED = ["Orders, by country?", "Orders still pending?", "Cars in the fleet?"];

/** A round mark, blue with a tick or red with a cross. */
const mark = (/** @type {Theme} */ c, /** @type {number} */ x, /** @type {number} */ y, /** @type {boolean} */ good) =>
  `<circle cx="${x}" cy="${y}" r="8" fill="${good ? c.blue : c.red}"/><path d="${good ? `M${x - 3.5} ${y}l2.5 3l4.5 -5.5` : `M${x - 3} ${y - 3}l6 6m0 -6l-6 6`}" fill="none" stroke="#ffffff" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>`;

/** Lines standing for writing, each as long as given. */
const scribble = (/** @type {string} */ color, /** @type {number} */ x, /** @type {number} */ y, /** @type {number[]} */ lengths) =>
  `<path d="${lengths.map((length, i) => `M${x} ${y + 11 * i}h${length}`).join("")}" stroke="${color}" stroke-width="3" stroke-linecap="round"/>`;

/** A step: a drawing, what happens, and the words that do it. */
const step = (/** @type {(c: Theme, x: number, y: number) => string[]} */ drawing, /** @type {string[]} */ lines, /** @type {string} */ command) => /** @type {Draw} */ ((c, x, y, w, h) => [
  panel(c, x, y, w, h),
  ...drawing(c, x + w / 2, y + 16),
  ...lines.map((line, i) => text(x + 14, y + 112 + 19 * i, line, { fill: c.muted })),
  rect(x + 14.5, y + h - 41.5, w - 29, 27, `rx="6" fill="${c.card}" stroke="${c.border}"`),
  text(x + 24, y + h - 23.5, command, { fill: c.ink, size: 11.5, mono: true }),
]);

/** Each drawing is 72 high, around the middle of its panel. */
const drawnTables = (/** @type {Theme} */ c, /** @type {number} */ x, /** @type {number} */ y) => [
  ...[x - 92, x + 28].flatMap((at) => [rect(at + 0.5, y + 4.5, 63, 63, `rx="6" fill="${c.card}" stroke="${c.border}"`), scribble(c.border, at + 12, y + 20, [40, 28, 40, 22])]),
  `<path d="M${x - 28} ${y + 31}H${x + 28}" stroke="${c.blue}" stroke-width="2"/>`,
  mark(c, x, y + 31, true),
];
const drawnFile = (/** @type {Theme} */ c, /** @type {number} */ x, /** @type {number} */ y) => [
  rect(x - 91.5, y + 0.5, 55, 71, `rx="6" fill="${c.card}" stroke="${c.border}"`),
  scribble(c.blue, x - 80, y + 16, [22]),
  scribble(c.border, x - 80, y + 27, [33, 26, 33, 18]),
  arrow(c.muted, x - 26, y + 36, x - 2, y + 36),
  rect(x + 8.5, y + 8.5, 83, 55, `rx="6" fill="${c.card}" stroke="${c.border}"`),
  text(x + 20, y + 41, "SQL", { fill: c.ink, size: 15, weight: 700, mono: true }),
  mark(c, x + 74, y + 36, true),
];
const drawnChecks = (/** @type {Theme} */ c, /** @type {number} */ x, /** @type {number} */ y) => [
  rect(x - 91.5, y + 0.5, 183, 71, `rx="6" fill="${c.card}" stroke="${c.border}"`),
  mark(c, x - 72, y + 21, true),
  scribble(c.border, x - 52, y + 21, [96]),
  mark(c, x - 72, y + 50, false),
  text(x - 54, y + 54.5, "dbtruth check", { fill: c.ink, size: 12.5, weight: 600, mono: true }),
];

const STEPS = ["1. Measure", "2. Give it to your agent", "3. Keep it true"];
const STEP_PANELS = [
  step(drawnTables, ["Runs the joins of your database", "on your own rows, read-only, and", "writes which ones hold: context/"], "npx dbtruth"),
  step(drawnFile, ["Your agent reads context/ before", "it writes SQL, and stops guessing", "from the names of columns."], "npx dbtruth init --skill"),
  step(drawnChecks, ["Data changes. The GitHub Action", "measures again on every pull", "request, and says what broke."], "FilipKalcic1/dbtruth-action@v1"),
];

const READS = ["*First: reads context/", "What was measured, for the tables", "you ask about. No database needed."];
const MEASURES = ["*Not sure of a join: measures it", "The MCP server runs the join on", "your rows. No API key."];
const words = (/** @type {string[]} */ [title = "", ...lines]) => /** @type {[string, string[]]} */ ([title.replace(/^\*/, ""), lines]);

function agentWide(/** @type {Theme} */ c, /** @type {number} */ orders) {
  return svg(c, 896, 282, [
    ...card(c, "You ask", ["How many orders came", "from each country?"], 20, 20, 220, 88),
    ...card(c, "Your agent", ["Claude Code, Cursor", "or any other."], 338, 20, 220, 88),
    ...card(c, "SQL that fits your rows", ["LEFT JOIN customers", `*All ${orders} orders counted.`], 656, 20, 220, 88),
    arrow(c.muted, 250, 64, 328, 64),
    arrow(c.muted, 568, 64, 646, 64),
    ...card(c, ...words(READS), 160, 172, 280, 90),
    ...card(c, ...words(MEASURES), 456, 172, 280, 90),
    arrow(c.muted, 389, 162, 389, 118),
    both(c.muted, 507, 118, 507, 162),
  ]);
}

function agentNarrow(/** @type {Theme} */ c, /** @type {number} */ orders) {
  /** @type {[string, string[]][]} */
  const cards = [["You ask your agent", ["How many orders came from each country?"]], words(READS), words(MEASURES), ["SQL that fits your rows", ["LEFT JOIN customers", `*All ${orders} orders counted.`]]];
  const at = (/** @type {number} */ i) => (i === 0 ? 16 : 16 + 64 + 36 + (i - 1) * (82 + 36));
  return svg(c, 400, at(3) + 82 + 16, cards.flatMap(([title, lines], i) => [...card(c, title, lines, 16, at(i), 368, i === 0 ? 64 : 82), ...(i === 0 ? [] : [arrow(c.muted, 200, at(i) - 29, 200, at(i) - 7)])]));
}

/** The comment the README quotes: its first line, and the join it names, before and after. */
export function comment(/** @type {string} */ readme) {
  const first = /^> (dbtruth: \d+ regression.*)$/m.exec(readme)?.[1];
  const parts = /^> \| regression \| ` relationship:(\w+)\.\w+->(\w+)\.\w+ ` \| confirmed ([\d.]+)% \| broken ([\d.]+)% \|$/m.exec(readme);
  if (first === undefined || parts === null) throw new Error("README.md's comment on a pull request is not one this script can draw");
  const [, from = "", to = "", before = "", after = ""] = parts;
  return { first, from, to, before, after };
}

/** The share of rows that match, as a number and a bar, over two lines about it. */
const sharePanel = (/** @type {string} */ rate, /** @type {string[]} */ lines) => /** @type {Draw} */ ((c, x, y, w, h) => {
  const width = w - 28;
  const matching = Math.round(width * (Number(rate) / 100));
  return [
    panel(c, x, y, w, h),
    text(x + 12, y + 56, `${rate}%`, { fill: c.ink, size: 44, weight: 600 }),
    rect(x + 14, y + 78, matching === width ? width : matching - 1, 10, `rx="3" fill="${c.blue}"`),
    ...(matching === width ? [] : [rect(x + 14 + matching + 1, y + 78, width - matching - 1, 10, `rx="3" fill="${c.red}"`)]),
    ...lines.map((line, i) => text(x + 14, y + 118 + 19 * i, line, { fill: c.muted })),
  ];
});

const commentPanel = (/** @type {ReturnType<typeof comment>} */ { first, from, to, before, after }) => /** @type {Draw} */ ((c, x, y, w, h) => [
  panel(c, x, y, w, h),
  text(x + 14, y + 24, first, { fill: c.ink, weight: 600 }),
  `<path d="M${x + 0.5} ${y + 38.5}h${w - 1}" stroke="${c.border}"/>`,
  text(x + 14, y + 60, `${from} -> ${to}`, { fill: c.ink, size: 12, mono: true }),
  text(x + 14, y + 80, `confirmed ${before}%`, { fill: c.muted }),
  arrow(c.muted, x + 132, y + 76, x + 150, y + 76),
  text(x + 158, y + 80, `broken ${after}%`, { fill: c.ink, weight: 600 }),
  mark(c, x + 22, y + 113, false),
  text(x + 38, y + 118, "The check fails, so you see it", { fill: c.muted }),
  text(x + 38, y + 137, "before you merge.", { fill: c.muted }),
]);

const CHECKED = ["When you commit context/", "Then the data changes", "The next pull request"];
const checkPanels = (/** @type {ReturnType<typeof comment>} */ said) => [
  sharePanel(said.before, [`Every row of ${said.from}`, `finds its row in ${said.to}.`]),
  sharePanel(said.after, ["The others point at rows of", `${said.to} that are not there.`]),
  commentPanel(said),
];

/** Every picture by the path it is written to. */
export function pictures(/** @type {string} */ readme) {
  const join = brokenJoin(readme);
  const asked = answers(readme);
  const said = comment(readme);
  const orders = asked[0]?.measured ?? 0;
  return Object.fromEntries(
    Object.entries(THEMES).flatMap(([theme, c]) => [
      [`docs/images/join-wide-${theme}.svg`, joinWide(c, join)],
      [`docs/images/join-narrow-${theme}.svg`, joinNarrow(c, join)],
      [`docs/images/answers-wide-${theme}.svg`, threeWide(c, ASKED, asked.map(answerPanel), 176, false)],
      [`docs/images/answers-narrow-${theme}.svg`, threeNarrow(c, ASKED, asked.map(answerPanel), 176, false)],
      [`docs/images/steps-wide-${theme}.svg`, threeWide(c, STEPS, STEP_PANELS, 212)],
      [`docs/images/steps-narrow-${theme}.svg`, threeNarrow(c, STEPS, STEP_PANELS, 212)],
      [`docs/images/agent-wide-${theme}.svg`, agentWide(c, orders)],
      [`docs/images/agent-narrow-${theme}.svg`, agentNarrow(c, orders)],
      [`docs/images/check-wide-${theme}.svg`, threeWide(c, CHECKED, checkPanels(said), 154)],
      [`docs/images/check-narrow-${theme}.svg`, threeNarrow(c, CHECKED, checkPanels(said), 154)],
      [`docs/images/flow-wide-${theme}.svg`, flowWide(c)],
      [`docs/images/flow-narrow-${theme}.svg`, flowNarrow(c)],
    ]),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url));
  mkdirSync(`${root}/docs/images`, { recursive: true });
  for (const [path, picture] of Object.entries(pictures(readFileSync(`${root}/README.md`, "utf8")))) writeFileSync(`${root}/${path}`, picture);
}
