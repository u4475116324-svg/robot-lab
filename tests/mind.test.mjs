import assert from "node:assert/strict";
import { parseJson, toBrainResult, sayPolish } from "../js/mind.js";
let fails = 0; const t = (n, f) => { try { f(); console.log("ok  ", n); } catch (e) { fails++; console.log("FAIL", n, "\n     ", e.message); } };
t("JSON z odpowiedzi modelu", () => {
  assert.deepEqual(parseJson('```json\n{"visible": true, "direction": "left"}\n```'), { visible: true, direction: "left" });
  assert.equal(parseJson('{"room": "bedroom|bathroom|hallway|other"}').room, null, "skopiowany szablon = brak");
  assert.equal(parseJson("nie wiem"), null);
});
t("wynik dla mózgu", () => {
  assert.deepEqual(toBrainResult("find_person", { visible: true, direction: "right" }), { visible: true, direction: "right" });
  assert.deepEqual(toBrainResult("find_cat", { visible: false, open_way: "left" }), { visible: false, direction: "left" });
  assert.deepEqual(toBrainResult("hide", { hiding_spot: true, direction: "center" }), { visible: true, direction: "center" });
  assert.deepEqual(toBrainResult("hide", null), { visible: false, direction: "none" });
});
t("krótkie polskie zdania", () => {
  assert.equal(sayPolish("describe", { room: "bedroom", people: 1, cat: false, objects: ["bed", "pillow", "spaceship"] }), "Chyba jestem w sypialni. Widzę jedną osobę. Widzę też łóżko i poduszkę.");
  assert.equal(sayPolish("find_cat", { visible: true, direction: "left" }), "Coś widzę po lewej. Sprawdzę!");
  assert.equal(sayPolish("find_person", { visible: false, open_way: "right" }), "Nie widzę nikogo. Pojadę w prawo.");
  assert.equal(sayPolish("hide", { hiding_spot: true, direction: "center", what: "bed" }), "Tam przede mną jest dobra kryjówka!");
});
console.log(fails ? `\n${fails} nie przeszło` : "\nwszystkie testy OK"); process.exit(fails ? 1 : 0);
