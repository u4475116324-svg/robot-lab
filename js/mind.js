// Umysł robota: model obrazowo-językowy (VLM) do trudniejszych sytuacji.
// Backendy: "local" – LFM2.5-VL w przeglądarce (Transformers.js, WebGPU);
//           "openai" – serwer zgodny z API OpenAI (np. Ollama / LM Studio na komputerze albo usługa z kluczem) – eksperymentalnie.
// Pytamy po angielsku o krótki JSON; po polsku mówi robot (szablony poniżej) – krótko i bezpiecznie dla dzieci.

const LOCAL_MODELS = {
  "450m": ["onnx-community/LFM2.5-VL-450M-ONNX", "LiquidAI/LFM2.5-VL-450M-ONNX"],
  "1.6b": ["LiquidAI/LFM2.5-VL-1.6B-ONNX", "onnx-community/LFM2.5-VL-1.6B-ONNX"],
};
const DTYPES = [
  { embed_tokens: "fp16", vision_encoder: "fp16", decoder_model_merged: "q4f16" },
  { embed_tokens: "fp16", vision_encoder: "fp16", decoder_model_merged: "q4" },
];

export const TASKS = {
  find_person: 'Camera of a small floor robot. Is a person or part of a person (legs, feet) visible? ' +
    'Answer ONLY one JSON object: {"visible": true or false, "direction": "left" or "center" or "right" or "none", "open_way": "left" or "center" or "right"}',
  find_cat: 'Camera of a small floor robot. Is a cat or part of a cat (tail, paws) visible? ' +
    'Answer ONLY one JSON object: {"visible": true or false, "direction": "left" or "center" or "right" or "none", "open_way": "left" or "center" or "right"}',
  hide: 'Camera of a small floor robot (15 cm tall) that wants to hide. Is there a good hiding spot (under a bed, table, chair, sofa, behind a curtain)? ' +
    'Answer ONLY one JSON object: {"hiding_spot": true or false, "direction": "left" or "center" or "right" or "none", "what": "one or two words"}',
  stuck: 'Camera of a small floor robot (15 cm tall) that is stuck and cannot drive forward. Where is the floor free to drive? ' +
    'Answer ONLY one JSON object: {"free": "left" or "center" or "right" or "back"}',
  describe: 'Camera of a small floor robot. Answer ONLY one JSON object: ' +
    '{"room": "kitchen" or "living room" or "bedroom" or "bathroom" or "hallway" or "other", "people": number, "cat": true or false, "objects": ["up to 3 short names"]}',
};

export class Mind {
  constructor({ onStatus } = {}) {
    this.onStatus = onStatus || (() => {});
    this.backend = "local"; this.ready = false; this.busy = false; this.model = null; this.info = "";
    this.remote = { url: "", key: "", model: "" };
  }

  async loadLocal(key = "450m") {
    if (this.ready && this.localKey === key) return;
    this.onStatus("wczytuję umysł (VLM)…");
    const TJS = (this.TJS = this.TJS || (await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2")));
    if (this.model) { try { await this.model.dispose(); } catch {} this.model = null; this.ready = false; }
    const files = {};
    const cb = (p) => { if (p.status === "progress" && p.file) { files[p.file] = p;
      const l = Object.values(files).reduce((a, f) => a + (f.loaded || 0), 0), t = Object.values(files).reduce((a, f) => a + (f.total || 0), 0);
      this.onStatus(`pobieram umysł: ${(l / 1e6).toFixed(0)}/${(t / 1e6).toFixed(0)} MB`); } };
    const errs = [];
    for (const id of LOCAL_MODELS[key]) {
      let proc; try { proc = await TJS.AutoProcessor.from_pretrained(id, { progress_callback: cb }); } catch (e) { errs.push(String(e.message || e)); continue; }
      for (const dtype of DTYPES) {
        try {
          this.model = await TJS.AutoModelForImageTextToText.from_pretrained(id, { device: "webgpu", dtype, progress_callback: cb });
          this.processor = proc; this.processor.image_processor.do_image_splitting = false;
          this.ready = true; this.localKey = key; this.info = id.split("/")[1];
          this.onStatus("umysł gotowy: " + this.info); return;
        } catch (e) { errs.push(String(e.message || e)); }
      }
    }
    throw new Error("nie udało się wczytać VLM: " + errs.slice(0, 2).join(" | "));
  }

  configureRemote({ url, key, model }) { this.remote = { url: (url || "").replace(/\/+$/, ""), key: key || "", model: model || "" }; this.backend = "openai"; this.ready = !!url; this.info = "serwer: " + url; }

  // canvas: obraz z kamery (dłuższy bok 256–512 px). Zwraca { json, text, ms }.
  async ask(task, canvas) {
    if (!this.ready) throw new Error("umysł nie jest wczytany");
    if (this.busy) throw new Error("umysł jest zajęty");
    this.busy = true; const t0 = performance.now();
    try {
      const text = this.backend === "openai" ? await this.askRemote(TASKS[task], canvas) : await this.askLocal(TASKS[task], canvas);
      return { json: parseJson(text), text, ms: Math.round(performance.now() - t0) };
    } finally { this.busy = false; }
  }

  async askLocal(prompt, canvas) {
    const TJS = this.TJS, proc = this.processor;
    const image = TJS.RawImage.fromCanvas(canvas).rgb();
    const messages = [{ role: "user", content: [{ type: "image" }, { type: "text", text: prompt }] }];
    const text = proc.apply_chat_template(messages, { add_generation_prompt: true });
    const inputs = await proc(image, text);
    const ids = await this.model.generate({ ...inputs, max_new_tokens: 64, do_sample: false });
    const n = inputs.input_ids.dims[1];
    const outIds = ids.slice(null, [n, null]);
    return proc.tokenizer.batch_decode(outIds, { skip_special_tokens: true })[0];
  }

  async askRemote(prompt, canvas) {
    const { url, key, model } = this.remote;
    const res = await fetch(url + "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
      body: JSON.stringify({
        model: model || "default", max_tokens: 120, temperature: 0,
        messages: [{ role: "user", content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: canvas.toDataURL("image/jpeg", 0.8) } } ] }],
      }),
    });
    if (!res.ok) throw new Error(`serwer: ${res.status} ${(await res.text()).slice(0, 120)}`);
    const j = await res.json();
    return j.choices?.[0]?.message?.content || "";
  }
}

// Wyciąga pierwszy obiekt JSON; skopiowane z pytania listy wariantów („left or right”) traktuje jak brak odpowiedzi.
export function parseJson(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o = null;
  try { o = JSON.parse(m[0]); } catch {
    try { o = JSON.parse(m[0].replace(/'/g, '"').replace(/,\s*}/g, "}")); } catch { return null; }
  }
  for (const k of Object.keys(o)) if (typeof o[k] === "string" && /\bor\b|\|/.test(o[k])) o[k] = null;
  return o;
}

// Wynik VLM -> wskazówka dla mózgu: { visible, direction }
export function toBrainResult(task, j) {
  if (!j) return { visible: false, direction: "none" };
  const dir = (d) => (["left", "center", "right"].includes(d) ? d : "none");
  if (task === "hide") return { visible: !!j.hiding_spot, direction: j.hiding_spot ? dir(j.direction) : "none" };
  if (task === "stuck") return { visible: false, direction: ["left", "center", "right", "back"].includes(j.free) ? j.free : "none" };
  if (j.visible === true) return { visible: true, direction: dir(j.direction) === "none" ? "center" : dir(j.direction) };
  return { visible: false, direction: dir(j.open_way) };   // nie widać – podpowiedź, gdzie jest wolna droga
}

/* ---------- krótkie polskie odpowiedzi (bez swobodnego tekstu z modelu = bezpiecznie dla dzieci) ---------- */
const ROOMS = { kitchen: "w kuchni", "living room": "w salonie", bedroom: "w sypialni", bathroom: "w łazience", hallway: "w przedpokoju" };
const OBJ = { bed: "łóżko", sofa: "kanapę", couch: "kanapę", table: "stół", chair: "krzesło", chairs: "krzesła", tv: "telewizor", television: "telewizor",
  door: "drzwi", window: "okno", plant: "roślinę", shoes: "buty", shoe: "but", clothes: "ubrania", toy: "zabawkę", toys: "zabawki", box: "pudełko",
  bag: "torbę", carpet: "dywan", rug: "dywan", wardrobe: "szafę", closet: "szafę", cabinet: "szafkę", desk: "biurko", lamp: "lampę", book: "książkę",
  books: "książki", cable: "kabel", ball: "piłkę", pillow: "poduszkę", blanket: "koc", curtain: "zasłonę", shelf: "półkę", bottle: "butelkę", cup: "kubek" };
const DIRS = { left: "po lewej", right: "po prawej", center: "przede mną" };

export function sayPolish(task, j) {
  if (!j) return "Hmm, nie jestem pewien, co widzę.";
  if (task === "describe") {
    const parts = [];
    parts.push(ROOMS[j.room] ? `Chyba jestem ${ROOMS[j.room]}.` : "Nie wiem, w jakim jestem pokoju.");
    const p = Number(j.people) || 0;
    if (p === 1) parts.push("Widzę jedną osobę."); else if (p > 1) parts.push(`Widzę ${p} osoby.`);
    if (j.cat === true) parts.push("I kota!");
    const objs = (Array.isArray(j.objects) ? j.objects : []).map((o) => OBJ[String(o).toLowerCase().trim()]).filter(Boolean).slice(0, 2);
    if (objs.length) parts.push(`Widzę też ${objs.join(" i ")}.`);
    return parts.join(" ");
  }
  if (task === "stuck") { const G = { left: "w lewo", right: "w prawo", center: "prosto", back: "do tyłu" }; return G[j.free] ? `Spróbuję ${G[j.free]}.` : "Nie wiem którędy. Cofnę się."; }
  if (task === "hide") return j.hiding_spot ? `Tam ${DIRS[j.direction] || ""} jest dobra kryjówka!` : "Tu nie ma gdzie się schować.";
  const cat = task === "find_cat";
  // mały VLM potrafi „zobaczyć” kota w poduszce – mówimy ostrożnie i sprawdzamy
  if (j.visible === true) return `Coś widzę ${DIRS[j.direction] || "przede mną"}. Sprawdzę!`;
  const GO = { left: "w lewo", right: "w prawo", center: "prosto" }, none = cat ? "Nie widzę kota." : "Nie widzę nikogo.";
  return GO[j.open_way] ? `${none} Pojadę ${GO[j.open_way]}.` : none;
}
