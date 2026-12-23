// Połączenie z Pico przez kabel USB.
//  - komputer (Windows/Linux/Mac): Web Serial – zwykły port szeregowy (COM),
//  - Android: WebUSB – Chrome na obecnych Androidach przez Web Serial widzi tylko Bluetooth, nie kabel USB,
//    więc rozmawiamy z Pico bezpośrednio jako z urządzeniem USB (klasa CDC – tak przedstawia się MicroPython).
// Zwraca obiekt: { kind, write(Uint8Array), readLoop(onText), onDisconnect(cb) }.

export async function connectPico({ preferUsb = /Android/i.test(navigator.userAgent) } = {}) {
  if (preferUsb && navigator.usb) return connectUsb();
  if (navigator.serial) return connectSerial();
  if (navigator.usb) return connectUsb();
  throw new Error("ta przeglądarka nie obsługuje ani Web Serial, ani WebUSB (użyj Chrome)");
}

async function connectSerial() {
  const port = await navigator.serial.requestPort();
  await port.open({ baudRate: 115200 });
  try { await port.setSignals({ dataTerminalReady: true, requestToSend: true }); } catch {}
  const writer = port.writable.getWriter();
  return {
    kind: "serial",
    write: (bytes) => writer.write(bytes),
    async readLoop(onText) {
      const reader = port.readable.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) { const { value, done } = await reader.read(); if (done) break; onText(value); }
    },
    onDisconnect(cb) { port.addEventListener("disconnect", cb); },
  };
}

async function connectUsb() {
  const dev = await navigator.usb.requestDevice({ filters: [{ vendorId: 0x2e8a }] });   // Raspberry Pi
  await dev.open();
  if (!dev.configuration) await dev.selectConfiguration(1);
  let ctrl = null, data = null;
  for (const itf of dev.configuration.interfaces) {
    const cls = itf.alternates[0].interfaceClass;
    if (cls === 0x02) ctrl = itf;        // CDC – sterowanie
    if (cls === 0x0a) data = itf;        // CDC – dane
  }
  if (!data) throw new Error("Pico nie ma portu USB do rozmowy – czy działa na nim MicroPython?");
  if (ctrl) { try { await dev.claimInterface(ctrl.interfaceNumber); } catch {} }
  await dev.claimInterface(data.interfaceNumber);
  const eps = data.alternates[0].endpoints;
  const epIn = eps.find((e) => e.direction === "in").endpointNumber, epOut = eps.find((e) => e.direction === "out").endpointNumber;
  const idx = ctrl ? ctrl.interfaceNumber : 0;
  try {
    // 115200 8N1 i sygnał DTR/RTS („ktoś słucha”) – bez DTR MicroPython może nie odsyłać tekstu
    await dev.controlTransferOut({ requestType: "class", recipient: "interface", request: 0x20, value: 0, index: idx }, new Uint8Array([0x00, 0xc2, 0x01, 0x00, 0, 0, 8]));
    await dev.controlTransferOut({ requestType: "class", recipient: "interface", request: 0x22, value: 0x03, index: idx });
  } catch {}
  let queue = Promise.resolve();
  const write = (bytes) => (queue = queue.then(() => dev.transferOut(epOut, bytes)).then(() => {}));
  return {
    kind: "usb",
    write,
    async readLoop(onText) {
      const dec = new TextDecoder();
      for (;;) {
        const r = await dev.transferIn(epIn, 64);
        if (r.status === "ok" && r.data && r.data.byteLength) onText(dec.decode(r.data, { stream: true }));
      }
    },
    onDisconnect(cb) { navigator.usb.addEventListener("disconnect", (e) => { if (e.device === dev) cb(); }); },
  };
}
