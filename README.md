# Robot Lab (v0.5)

- `robot.html` – **robot**: telefon jako mózg, człowiek jako silniki. Dwa tryby: z mapą (ARCore: pozycja, głębia, mapa, miejsca, jazda do pokoi) i bez mapy (kamera + model głębi).
  - `js/brain.js` – komendy, zachowania (chodź, szukaj po całym mieszkaniu, goń kota, chowaj się, jedź do miejsca), potwierdzanie celu
  - `js/map.js` – siatka zajętości, trasa A*, granica niezbadanego terenu, miejsca
  - `js/xr.js` – sesja ARCore (WebXR): pozycja, obraz do YOLO, głębia jako punkty 3D
  - `js/mind.js` – umysł VLM (LFM2.5-VL na telefonie albo serwer zgodny z OpenAI), krótkie polskie odpowiedzi z szablonów
  - `tests/` – testy logiki (`node tests/brain.test.mjs` itd.)
- `lab.html` – testy telefonu (opis niżej) + test YOLO na obrazie z sesji ARCore.

## Lab testów

Strona sprawdza, czy Chrome na telefonie (Galaxy A54) wystarczy jako mózg robota:

1. **Funkcje przeglądarki** – WebGPU, kamera, rozpoznawanie mowy, polski głos, żyroskop, ARCore (WebXR), Web Serial/WebUSB.
2. **Modele** – YOLO26n (detekcja) i YOLO26n-depth (głębia w metrach), z pliku albo z folderu `models/`.
3. **Test na żywo** – ile cykli na sekundę wychodzi z kamery (detekcja, głębia albo oba), z limitem 1/2/4 razy na sekundę. Test 5-minutowy pokazuje, czy telefon zwalnia z gorąca.
4. **Głos i czujniki** – szybki test mowy po polsku, głosu robota i żyroskopu.
5. **Test ARCore** – telefon na wysokości robota, jedziesz nim po mieszkaniu, a na mapce widać trasę i ile razy zgubił pozycję.
6. **Raport** – jeden przycisk kopiuje wszystkie wyniki do wklejenia w czacie.

Kamera, mikrofon i ARCore działają tylko pod adresem **https** (albo `localhost`).

## Krok 1. Modele (na laptopie, raz)

Potrzebny Python 3.10+:

```
pip install ultralytics
yolo export model=yolo26n.pt format=onnx imgsz=320
yolo export model=yolo26n-depth.pt format=onnx imgsz=384
```

Powstaną `yolo26n.onnx` (~10 MB) i `yolo26n-depth.onnx` (~25 MB). Dla porównania z apką Ultralytics możesz też wyeksportować głębię w domyślnym rozmiarze 768 (bez `imgsz`).

Skopiuj oba pliki na telefon (kabel, Dysk Google). Na stronie wybierasz je raz w sekcji 2 – zapisują się w pamięci strony.

(Pliki `.tflite` z `format=litert` też działają i w przeglądarce są zwykle szybsze, ale ten eksport działa tylko na Linuksie i macOS.)

## Krok 2. Hosting – wybierz jedną opcję

### A) GitHub Pages (polecane, darmowe https)

1. github.com → **New repository** → nazwa np. `robot-lab` → **Public** → Create.
2. **uploading an existing file** → przeciągnij `index.html`, plik `.nojekyll` i folder `vendor` → **Commit changes**.
   Plik `.nojekyll` jest ważny: bez niego GitHub pominie pliki biblioteki zaczynające się od `_`. Jeśli go nie widać, dodaj go przez **Add file → Create new file** (nazwa `.nojekyll`, pusta treść).
3. **Settings → Pages** → Source: *Deploy from a branch* → `main` / `(root)` → Save.
4. Po minucie strona jest pod `https://TWÓJ-LOGIN.github.io/robot-lab/` – otwórz ją w Chrome na telefonie.

Modeli nie wrzucaj do repo przez przeglądarkę (limit 25 MB na plik) – wybierz je na telefonie.

### B) Z laptopa w domowej sieci

1. W folderze strony: `python -m http.server 8000`
2. Na telefonie w Chrome: `chrome://flags/#unsafely-treat-insecure-origin-as-secure` → wpisz `http://IP-LAPTOPA:8000` → Enabled → Relaunch.
3. Otwórz `http://IP-LAPTOPA:8000` na telefonie.

## Co odesłać

Przejdź sekcje 1–5, potem w sekcji 6 **Kopiuj raport** i wklej go w czacie.

Najważniejsze testy:
- test na żywo „detekcja + głębia” bez limitu, potem z limitem 2/s,
- **Test 5 min** (grzanie),
- **Test ARCore** z telefonem ok. 15 cm nad podłogą: przejedź 2–3 pokoje i wróć do startu – na mapce widać, czy trasa się „zamyka”.

## Licencje

`vendor/ultralytics-yolo` to biblioteka [@ultralytics/yolo](https://www.npmjs.com/package/@ultralytics/yolo) (AGPL-3.0), modele YOLO26 – Ultralytics (AGPL-3.0). Do użytku prywatnego bez ograniczeń.

## Pico (silniki)
- `firmware/main.py` – program MicroPython dla Raspberry Pi Pico 2: polecenia `M <lewy> <prawy>` (−100…100) przez USB,
  stop po 0,5 s bez poleceń. Piny (jak połączono w robocie): lewy silnik GP4/GP5, prawy GP6/GP7 (moduł DFRobot HR8833). Bateria: dzielnik 10k/10k na GP26, polecenie `B`.
- `pico.html` – strona testu silników (Web Serial, Chrome na laptopie lub telefonie).
