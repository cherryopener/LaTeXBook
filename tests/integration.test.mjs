// 통합 시험: 견본 책 → render(renderBook) → layout(buildDocument, 미리보기) → PDF
// 교사용·학생용 × A4·도련판. 결과물: out/integration/
// 확인: 쪽 크기, 대체 글꼴 없음, 두 판의 쪽수와 문항 쪽 같음, 학생용 PDF에 정답·해설·교사 메모 글자 없음, 기대 경고
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { openBrowser, ROOT } from "./lib/browser.mjs";
import { assembleBook } from "../src/book.js";
import { renderBook } from "../src/render/index.js";
import { buildDocument } from "../src/layout/index.js";

const PORT = 8805;
const BOOK_DIR = path.join(ROOT, "samples/sample-book");
const OUT = path.join(ROOT, "out/integration");
fs.mkdirSync(OUT, { recursive: true });
const fails = [];
const check = (ok, msg) => { console.log(`${ok ? "  ok  " : "  실패"} ${msg}`); if (!ok) fails.push(msg); };
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" });
const mm = (pt) => (pt * 25.4) / 72;

// 책 폴더 읽기
const files = {};
(function walk(dir) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p);
    else if (/\.(json|md)$/.test(f.name)) files[path.relative(BOOK_DIR, p)] = fs.readFileSync(p, "utf8");
  }
})(BOOK_DIR);
const book = assembleBook("sample-book", files);
const exists = (src) => fs.existsSync(path.join(BOOK_DIR, src));
const resolveAsset = (src) => (exists(src) ? `http://localhost:${PORT}/samples/sample-book/${src}` : null);
const readSvg = (src) => (src.endsWith(".svg") && exists(src) ? fs.readFileSync(path.join(BOOK_DIR, src), "utf8") : null);

const ALLOWED_FONT = /^(KaTeX_|NotoSerifKR|Pretendard|Rajdhani|RubikGlitch|Wallpoet|Tinos|EBGaramond)/;
const SIZE = { a4: [210, 297], "a4-bleed": [216, 303] };

const t = await openBrowser({ port: PORT });
const results = {};
for (const paper of ["a4", "a4-bleed"]) {
  for (const edition of ["teacher", "student"]) {
    const name = `book-${edition}-${paper}`;
    const r = renderBook(book, { edition, resolveAsset, readSvg });
    const doc = buildDocument(r.html, { paper, edition, theme: book.print.theme, print: { ...book.print, paper }, resolveAsset, title: "견본 물리", baseUrl: `http://localhost:${PORT}/` });
    fs.writeFileSync(path.join(OUT, `${name}.html`), doc);
    const page = await t.page(`/tests/pages/integration.html?doc=/out/integration/${name}.html`);
    await page.waitForFunction(() => window.__result, null, { timeout: 180000 });
    const res = await page.evaluate(() => window.__result);
    if (res.error) { check(false, `${name}: 조판 오류 ${res.error}`); continue; }
    const pdf = path.join(OUT, `${name}.pdf`);
    await page.pdf({ path: pdf, preferCSSPageSize: true, printBackground: true });
    await page.close();
    results[name] = { ...res, renderWarnings: r.warnings };
    console.log(`${name}: ${res.pages}쪽, 조판 ${res.ms}ms, 경고(변환) ${r.warnings.map((w) => w.code).join(",")} / (조판) ${res.warnings.map((w) => w.code).join(",")}`);

    const [, w, h] = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(sh("pdfinfo", [pdf])).map(Number);
    const [ew, eh] = SIZE[paper];
    check(Math.abs(mm(w) - ew) <= 0.5 && Math.abs(mm(h) - eh) <= 0.5, `${name}: 크기 ${mm(w).toFixed(1)}×${mm(h).toFixed(1)}mm`);
    const fonts = sh("pdffonts", [pdf]).split("\n").slice(2).map((l) => l.split(/\s+/)[0].replace(/^[A-Z]{6}\+/, "")).filter(Boolean);
    const bad = [...new Set(fonts.filter((f) => !ALLOWED_FONT.test(f)))];
    check(bad.length === 0, `${name}: 대체 글꼴 없음 ${bad.length ? bad.join(",") : ""}`);
    fs.writeFileSync(path.join(OUT, `${name}.txt`), sh("pdftotext", ["-layout", pdf, "-"]));
  }
}

// 견본의 정전기 장 002번은 일부러 교사용 정답(:::source)이 단을 넘치게 만든 문항(source-overflow 시험용)이다.
// 그 문항부터는 교사용 쪽이 밀리는 것이 정상이므로, 그 앞까지만 두 판이 같은지 본다.
const INTENDED_OVERFLOW = "pr-2-1-002";
for (const paper of ["a4", "a4-bleed"]) {
  const T = results[`book-teacher-${paper}`], S = results[`book-student-${paper}`];
  if (!T || !S) continue;
  // 문항이 처음 나오는 쪽
  const where = (R) => { const m = {}; for (const p of R.pageInfo) for (const id of p.problems) m[id] ??= p.no; return m; };
  const wt = where(T), ws = where(S);
  const diff = Object.keys(wt).filter((id) => wt[id] !== ws[id] && id !== INTENDED_OVERFLOW);
  check(Object.keys(wt).length >= 7 && diff.length === 0, `${paper}: 문항 ${Object.keys(wt).length}개의 쪽이 두 판에서 같음(의도된 넘침 문항 제외) ${diff.join(",")}`);
  // 넘치는 문항은 나뉘지 않고 통째로 다음 단·쪽으로 갈 수 있으므로(한 쪽 2문항 break-inside: avoid, 2026-12-12) 두 판 중 앞선 쪽까지만 본다
  const cut = Math.min(wt[INTENDED_OVERFLOW] ?? Infinity, ws[INTENDED_OVERFLOW] ?? Infinity);
  const firstLine = (R) => Object.fromEntries(R.pageInfo.filter((p) => p.no <= cut).map((p) => [p.no, Math.min(...p.lines)]));
  const ft = firstLine(T), fsx = firstLine(S);
  const lineDiff = Object.keys(ft).filter((k) => ft[k] !== fsx[k]);
  check(lineDiff.length === 0, `${paper}: ${cut}쪽까지 쪽마다 시작하는 원고 줄이 두 판에서 같음 ${lineDiff.join(",")}`);
  check(T.pages - S.pages <= 1, `${paper}: 쪽수 차이는 의도된 넘침 1쪽 이하 (${T.pages} / ${S.pages})`);
}

// 쪽 배치: 1쪽 책 첫 쪽(제목+목차), 부 표지·개념 시작·문제 시작은 모두 짝수 쪽(chapterStart: left)
for (const name of Object.keys(results)) {
  const P = results[name].pageInfo;
  check(P[0]?.front, `${name}: 1쪽이 책 첫 쪽(제목+목차)`);
  const odd = P.filter((p) => (p.head || p.cover) && p.no % 2 === 1).map((p) => `${p.no}쪽(${p.head ?? p.cover})`);
  check(odd.length === 0, `${name}: 부 표지·개념·문제 시작이 모두 짝수 쪽 ${odd.join(", ")}`);
}
// 목차 쪽수 자동: 1쪽 글자에서 각 항목의 쪽수가 실제 쪽과 같은지
{
  const R = results["book-teacher-a4"];
  const want = {};
  for (const p of R.pageInfo) { if (p.cover) want[`#${p.cover}`] ??= p.no; if (p.head === "theory" && p.headOf) want[`#${p.headOf}`] ??= p.no; }
  const page1 = execFileSync("pdftotext", ["-f", "1", "-l", "1", "-layout", path.join(OUT, "book-teacher-a4.pdf"), "-"], { encoding: "utf8" });
  const nums = [...page1.matchAll(/(\d+)\s*$/gm)].map((m) => Number(m[1]));
  const expect = Object.values(want);
  check(expect.length >= 5 && expect.every((n) => nums.includes(n)), `목차 쪽수 자동(기대 ${expect.join(",")} / 1쪽 숫자 ${nums.join(",")})`);
}

// 학생용 PDF에 정답·교사 메모가 글자로 남지 않아야 함. 해설은 책 맨 뒤 "A 정답과 해설" 장에만(두 판 모두, 2026-11-13 사용자 결정)
const stuAll = fs.readFileSync(path.join(OUT, "book-student-a4.txt"), "utf8");
const teaAll = fs.readFileSync(path.join(OUT, "book-teacher-a4.txt"), "utf8");
const cutAnswers = (t) => { const i = t.lastIndexOf("정답과 해설"); return i > 0 ? [t.slice(0, i), t.slice(i)] : [t, ""]; };
const [stu, stuAns] = cutAnswers(stuAll), [tea, teaAns] = cutAnswers(teaAll);
check(stuAns.includes("한 방향으로만 곧게") && teaAns.includes("한 방향으로만 곧게") && stuAns.includes("6/2 = 3"), "두 판 모두 맨 뒤 정답과 해설에 해설 글");
check(!tea.includes("한 방향으로만 곧게") && !tea.includes("6/2 = 3"), "교사용 문제 쪽에도 해설 없음(맨 뒤로 감)");
for (const s of ["수업 메모", "한 방향 직선 운동"]) {
  check(tea.includes(s), `교사용에 "${s}" 있음(시험 문장 확인용)`);
  check(!stuAll.includes(s), `학생용에 "${s}" 없음`);
}
check(!/v\s*=\s*v\s*0/.test(stu), "학생용에 수식 빈칸 정답(v = v0 + at) 없음");
check(/v\s*=\s*v\s*0/.test(tea), "교사용에 수식 빈칸 정답 있음");

// 기대 경고
const wcodes = (n) => [...results[n].renderWarnings.map((w) => w.code), ...results[n].warnings.map((w) => w.code)];
const tw = wcodes("book-teacher-a4");
for (const c of ["missing-image", "unknown-ref", "source-overflow", "page-multiple"]) check(tw.includes(c), `교사용 경고에 ${c}`);
check(!wcodes("book-student-a4").includes("source-overflow"), "학생용에는 source-overflow 없음");

// 큰 표지가 다섯 이상인 책의 첫 쪽 목차(2026-11-14): 예전에는 Part마다 한 단이라 5부부터 쪽 밖으로 잘렸다.
// 여덟 Part 책은 목차 줄이 모두 1쪽 안에 있고 경고가 없어야 하며, 한 쪽에 담을 수 없는 긴 목차는 toc-overflow 경고.
{
  const tocBook = (n, chapters, tocDepth) => ({ id: "toc", config: { title: "목차 시험" },
    print: { ...book.print, tocDepth, front: { title: "Many Parts" } },
    parts: Array.from({ length: n }, (_, i) => ({ dir: `p${i + 1}`, palette: ["red", "teal", "violet"][i % 3],
      config: { title: `부 ${i + 1}`, print: { palette: ["red", "teal", "violet"][i % 3], cover: { title: `Part Title ${i + 1}` } } },
      chapters: Array.from({ length: chapters }, (_, j) => ({ path: `p${i + 1}/${j + 1}.md`, source: `---\ntitle: 장 ${i + 1}-${j + 1}\n---\n\n## 첫 절\n\n글\n\n## 둘째 절\n\n글\n` })) })) });
  const measure = async (name, b) => {
    const r = renderBook(b, { edition: "student" });
    const doc = buildDocument(r.html, { paper: "a4", edition: "student", theme: b.print.theme, print: { ...b.print, paper: "a4" }, title: name, baseUrl: `http://localhost:${PORT}/` });
    fs.writeFileSync(path.join(OUT, `${name}.html`), doc);
    const page = await t.page(`/tests/pages/integration.html?doc=/out/integration/${name}.html`);
    await page.waitForFunction(() => window.__result, null, { timeout: 180000 });
    const res = await page.evaluate(() => {
      const pages = [...document.querySelectorAll("[data-vivliostyle-page-container]")];
      const pr = pages[0].getBoundingClientRect();
      const lis = [...document.querySelectorAll(".book-toc li")];
      const out = lis.filter((li) => { const q = li.getBoundingClientRect(); return li.closest("[data-vivliostyle-page-container]") !== pages[0] || !q.width || q.left < pr.left - 1 || q.right > pr.right + 1 || q.top < pr.top - 1 || q.bottom > pr.bottom + 1; }).length;
      return { error: window.__result.error, lis: lis.length, out, warn: (window.__result.warnings ?? []).map((w) => w.code) };
    });
    if (name === "toc-8parts") await page.pdf({ path: path.join(OUT, `${name}.pdf`), preferCSSPageSize: true, printBackground: true, pageRanges: "1" });
    await page.close();
    return res;
  };
  const m8 = await measure("toc-8parts", tocBook(8, 2, 1));
  check(!m8.error && m8.lis === 32 && m8.out === 0, `큰 표지 8개 × 장 2개: 목차 ${m8.lis}줄이 모두 1쪽 안(쪽 밖 ${m8.out}) ${m8.error ?? ""}`);
  check(!m8.warn.includes("toc-overflow"), "큰 표지 8개: toc-overflow 경고 없음");
  const long = await measure("toc-too-long", tocBook(5, 4, 2));
  check(long.warn.includes("toc-overflow"), `한 쪽에 담을 수 없는 목차(${long.lis}줄): toc-overflow 경고`);
}
check(!wcodes("book-teacher-a4").includes("toc-overflow"), "견본 책: toc-overflow 경고 없음");
// 정답과 해설(2026-12-12): 해설 하나는 한 단 안에(번호만 앞 단에 남거나 다음 쪽으로 이어지지 않음)
for (const n of ["book-teacher-a4", "book-student-a4"]) check(!wcodes(n).includes("answer-split"), `${n}: 해설이 두 단에 걸치지 않음(answer-split 없음)`);

// 한 쪽 2문항(2026-12-12): Safari·Firefox(Zen)는 break-before: column 을 무시한다. 그 흉내(단 나눔 지시를 모두 끔)로 조판해도
// 짧은 문항 둘이 한 단에 함께 쌓이지 않고 문항마다 한 단을 차지해야 한다.
{
  const short = (n) => `::::problem\n짧은 문제 ${n}\n\n:::choices\n가\n나\n:::\n::::\n`;
  // ::columnbreak 가 든 문항: 혼자 한 쪽, 앞부분은 왼쪽 단·뒷부분(소문항 (2))은 오른쪽 단, 다음 문항은 새 쪽
  const split = (n) => `::::problem\n나뉘는 문제 ${n}\n\n(1) 앞 소문항\n\n::columnbreak\n\n(2) 뒤 소문항\n::::\n`;
  const b = { id: "p2", config: { title: "p2" }, print: { ...book.print },
    parts: [{ dir: "p1", palette: "teal", config: { title: "부" }, chapters: [{ path: "p1/1.md", source: `---\ntitle: 문제\n---\n\n::problems{per=4}\n\n${short(1)}\n${short(2)}\n\n::page{per=2}\n\n${short(3)}\n${short(4)}\n${short(5)}\n${split(6)}\n${short(7)}\n` }] }] };
  const r = renderBook(b, { edition: "student" });
  const doc = buildDocument(r.html, { paper: "a4", edition: "student", theme: b.print.theme, print: { ...b.print, paper: "a4" }, title: "p2", baseUrl: `http://localhost:${PORT}/` })
    .replace("</head>", "<style>.problem,.columnbreak,.problem-list[data-per] article.problem{break-before:auto!important}</style></head>");
  fs.writeFileSync(path.join(OUT, "per2-nocolbreak.html"), doc);
  const page = await t.page(`/tests/pages/integration.html?doc=/out/integration/per2-nocolbreak.html`);
  await page.waitForFunction(() => window.__result, null, { timeout: 180000 });
  const res = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll("[data-vivliostyle-page-container]").forEach((pg, i) => {
      const old = pg.style.display; pg.style.display = "block";
      const cols = new Map();
      for (const el of pg.querySelectorAll('.problem-list[data-per="2"] article.problem')) {
        const rects = [...el.getClientRects()].filter((q) => q.height > 1);
        const x = Math.round(rects[0]?.left ?? -1);
        cols.set(x, (cols.get(x) ?? 0) + 1);
        out.push({ page: i + 1, id: el.id, pieces: rects.length });
      }
      out.push({ page: i + 1, crowded: [...cols.values()].some((c) => c > 1) });
      for (const el of pg.querySelectorAll("article.problem.split")) {
        const [a, b] = [...el.querySelectorAll(":scope > .split-col")].map((c) => c.getBoundingClientRect());
        out.push({ page: i + 1, splitId: el.id, sideBySide: !!(a && b && b.left - a.right > 10 && Math.abs(a.top - b.top) < 2), alone: pg.querySelectorAll("article.problem").length === 1 });
      }
      pg.style.display = old;
    });
    return { out, error: window.__result.error };
  });
  await page.close();
  const probs = res.out.filter((o) => o.id);
  const splits = res.out.filter((o) => o.splitId);
  check(!res.error && probs.length === 5 && probs.every((o) => o.pieces === 1) && !res.out.some((o) => o.crowded),
    `한 쪽 2문항: 단 나눔 지시 없이도(Zen 흉내) 문항마다 한 단, 나뉘지 않음 ${JSON.stringify(probs)} ${res.error ?? ""}`);
  const p7 = probs.find((o) => o.id.endsWith("-007"));
  check(splits.length === 1 && splits[0].sideBySide && splits[0].alone && p7 && p7.page === splits[0].page + 1,
    `::columnbreak 문항: 단 나눔 지시 없이도 두 칸이 나란히, 혼자 한 쪽, 다음 문항은 다음 쪽 ${JSON.stringify(splits)} 7번 ${p7?.page}`);
}

// 그림 속 clip-path·gradient 참조(2026-11-24): Vivliostyle이 url(#이름)을 url(#viv-id-…)로 바꿔 잘라 내기가 무시되던 것.
// 조판 뒤 참조가 쪽 안의 실제 요소를 가리키고, 잘린 원이 칸 밖으로 나가지 않아야 한다.
{
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><defs><clipPath id="box"><rect x="0" y="0" width="100" height="100"/></clipPath>'
    + '<linearGradient id="g"><stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#00f"/></linearGradient></defs>'
    + '<g clip-path="url(#box)"><circle id="big" cx="100" cy="50" r="90" fill="url(#g)"/></g></svg>';
  const b = { id: "clip", config: { title: "clip" }, print: { ...book.print },
    parts: [{ dir: "p1", palette: "teal", config: { title: "부" }, chapters: [{ path: "p1/1.md", source: "---\ntitle: 그림\n---\n\n## 절\n\n::fig[잘라 내기]{src=images/c.svg w=60}\n" }] }] };
  const r = renderBook(b, { edition: "student", readSvg: () => svg, resolveAsset: () => "x" });
  const doc = buildDocument(r.html, { paper: "a4", edition: "student", theme: b.print.theme, print: { ...b.print, paper: "a4" }, title: "clip", baseUrl: `http://localhost:${PORT}/` });
  fs.writeFileSync(path.join(OUT, "svg-clip.html"), doc);
  const page = await t.page(`/tests/pages/integration.html?doc=/out/integration/svg-clip.html`);
  await page.waitForFunction(() => window.__result, null, { timeout: 180000 });
  const res = await page.evaluate(() => {
    const g = [...document.querySelectorAll("[data-vivliostyle-page-container] g[clip-path]")][0];
    const c = g?.querySelector("circle");
    const ref = (v) => (/url\(["']?#([^"')]+)/.exec(v ?? "") ?? [])[1];
    return { clip: g?.getAttribute("clip-path"), fill: c?.getAttribute("fill"),
      // 참조 대상이 같은 이름의 다른 요소(Vivliostyle이 만든 viv-id 표식)가 아니라 실제 clipPath·linearGradient여야 한다
      clipOk: document.getElementById(ref(g?.getAttribute("clip-path")))?.tagName === "clipPath",
      fillOk: document.getElementById(ref(c?.getAttribute("fill")))?.tagName === "linearGradient",
      error: window.__result.error };
  });
  await page.close();
  check(!res.error && res.clipOk && res.fillOk, `그림 속 참조가 쪽 안의 요소를 가리킴: clip-path ${res.clip}, fill ${res.fill} ${res.error ?? ""}`);
}

fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(results, null, 1));
await t.close();
console.log(`\n통합 시험: ${fails.length ? `${fails.length}개 실패` : "모두 통과"} (결과: out/integration/)`);
process.exit(fails.length ? 1 : 0);
