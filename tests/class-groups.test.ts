import test from "node:test";
import assert from "node:assert/strict";
import { gematria, numeral, toHebNum, parseTorah, seriesLabel, groupByTorah, groupByDaf, sortByClass, ordText } from "../components/classGroups";
import type { ClassSummary } from "../components/format";

const mk = (o: Partial<ClassSummary> & { id: string }): ClassSummary => ({
  ord: 0, ordLabel: "", title: "", fileName: "", daf: [], dafLabel: "", durationMs: 60000, summary: "", tags: [], audioUrl: "", hasTranscript: true, ...o,
});

test("gematria and numerals", () => {
  assert.equal(gematria("כ״א"), 21);
  assert.equal(gematria("ט''ו"), 15);
  assert.equal(gematria("רפ׳׳ב"), 282);
  assert.equal(numeral("נד"), 54);
  assert.equal(numeral("על"), 0);
  assert.equal(numeral("כי"), 0);
  assert.equal(toHebNum(15), "ט״ו");
  assert.equal(toHebNum(1), "א׳");
  assert.equal(toHebNum(272), "ער״ב");
});

test("parseTorah", () => {
  assert.deepEqual(parseTorah("8. ליקוטי מוהר״ן תורה ז - הדיבור"), { part: 1, num: 7 });
  assert.deepEqual(parseTorah("תורה ס''ב"), { part: 1, num: 62 });
  assert.deepEqual(parseTorah("תניינא ס''ז - חורבן"), { part: 2, num: 67 });
  assert.deepEqual(parseTorah("תניינא תורה עד - פרשת פרה"), { part: 2, num: 74 });
  assert.deepEqual(parseTorah("תניינא י''ב | אי''ה - Avi Ezri"), { part: 2, num: 12 });
  assert.equal(parseTorah("תורה על הכל"), null);
  assert.equal(parseTorah("שיעור כללי"), null);
});

test("seriesLabel", () => {
  assert.equal(seriesLabel("תורה א - שערי שלום"), "שערי שלום");
  assert.equal(seriesLabel("תורה כ''א | ישיבה"), "ישיבה");
  assert.equal(seriesLabel("תורה ז"), "");
  assert.equal(seriesLabel("תניינא תורה עד - פרשת פרה"), "פרשת פרה");
  assert.equal(seriesLabel("תניינא י''ב | אי''ה - Yeshiva de Teca"), "אי''ה - Yeshiva de Teca");
});

test("groupByTorah: title wins over folder, part I before Tinyana, series subgroups", () => {
  const f = (name: string, id = name) => [{ id, name }];
  const g = groupByTorah([
    mk({ id: "a", ord: 8, title: "8. תורה ז", folders: f("תורה א - שערי שלום"), folderSort: "0003" }),
    mk({ id: "b", ord: 2, title: "תורה א", folders: f("תורה א - שערי שלום"), folderSort: "0003" }),
    mk({ id: "c", ord: 1, title: "שיעור", folders: f("תורה א - אבי עזרי"), folderSort: "0001" }),
    mk({ id: "d", ord: 1, title: "תניינא ח", folders: f("תניינא ח") }),
    mk({ id: "e", ord: 3, title: "תורה ז", folders: f("תורה ז"), folderSort: "0009" }),
    mk({ id: "x", ord: 40, title: "בלי תורה" }),
  ]);
  assert.deepEqual(g.map((t) => t.title), ["תורה א׳", "תורה ז׳", "תניינא ח׳", "אחרות"]);
  assert.deepEqual(g[0].subs.map((s) => s.label), ["אבי עזרי", "שערי שלום"]);
  assert.deepEqual(g[1].subs.map((s) => [s.label, s.list.map((c) => c.id)]), [["", ["e"]], ["שערי שלום", ["a"]]]);
});

test("berajot: by class number, and by daf", () => {
  const list = [
    mk({ id: "6", ord: 6, ordLabel: "6", daf: [{ daf: "ד", amud: "ב" }] }),
    mk({ id: "12", ord: 12, ordLabel: "12", daf: [{ daf: "ה", amud: "ב" }] }),
    mk({ id: "4b", ord: 4, ordLabel: "4.", daf: [{ daf: "ג", amud: "ב" }] }),
    mk({ id: "4", ord: 4, ordLabel: "4", daf: [{ daf: "ג", amud: "א" }, { daf: "ג", amud: "ב" }] }),
    mk({ id: "44", ord: 44, ordLabel: "44", daf: [{ daf: "ט", amud: "א" }] }),
    mk({ id: "20", ord: 20, ordLabel: "20", daf: [{ daf: "ט", amud: "א" }] }),
  ];
  assert.deepEqual(sortByClass(list).map((c) => c.id), ["4", "4b", "6", "12", "20", "44"]);
  assert.equal(ordText(list[2]), "4");
  const d = groupByDaf(list);
  assert.deepEqual(d.map((x) => x.daf), ["ג", "ד", "ה", "ט"]);
  assert.deepEqual(d[0].list.map((c) => c.id), ["4", "4b"]);
  assert.deepEqual(d[3].list.map((c) => c.id), ["20", "44"]);
});

test("torahTitle and cleanTitle drop repeated prefixes", async () => {
  const { torahTitle } = await import("../components/classGroups");
  const { cleanTitle } = await import("../components/format");
  assert.equal(torahTitle("ליקוטי מוהר״ן תורה א - אשרי העם"), "אשרי העם");
  assert.equal(torahTitle("תניינא תורה עד - פרשת פרה"), "פרשת פרה");
  assert.equal(torahTitle("תורה ז"), "תורה ז");
  assert.equal(cleanTitle("4. ברכות ג ע״א, ג ע״ב - אין נכנסין לחורבה"), "אין נכנסין לחורבה");
});
