# Robot – program dla Raspberry Pi Pico 2 (MicroPython)
# Odbiera przez kabel USB polecenia w postaci tekstu:  "M <lewy> <prawy>\n"  (każdy od -100 do 100)
#   M 60 60    – prosto,   M -40 40 – obrót w lewo,   M 0 0 – stop
# Bezpiecznik: jeśli przez 0,5 s nie przyjdzie żadne polecenie, silniki stają.
#
# Połączenia (jak na schemacie):
#   lewy silnik  – GP6 i GP7 (nóżki 9 i 10)
#   prawy silnik – GP4 i GP5 (nóżki 6 i 7)
#   (tak jest połączone w robocie – sprawdzone testem 22.12; inne niż na pierwszym schemacie)
#   VCC modułu = 3V3(OUT) (pin 36), GND modułu = GND (pin 3) + minus koszyka baterii

import sys
import select
import time
from machine import Pin, PWM

# ---------- ustawienia do dopasowania po pierwszym teście ----------
INVERT_L = False   # lewe koło kręci się odwrotnie? zmień na True (albo zamień 2 przewody silnika)
INVERT_R = False   # to samo dla prawego
GAIN_L = 1.00      # robot ściąga w prawo? zmniejsz GAIN_R (np. 0.95); w lewo – zmniejsz GAIN_L
GAIN_R = 1.00
MIN_START = 25     # % – poniżej tego silnik buczy zamiast ruszyć; małe polecenia są podbijane do tej wartości
TIMEOUT_MS = 500   # bez polecenia dłużej niż tyle – stop
PWM_HZ = 20000     # 20 kHz – silniki nie piszczą

pins_l = (PWM(Pin(6)), PWM(Pin(7)))
pins_r = (PWM(Pin(4)), PWM(Pin(5)))
for p in pins_l + pins_r:
    p.freq(PWM_HZ)

led = Pin("LED", Pin.OUT)
FULL = 65535


def drive(pair, value, invert, gain):
    """value -100..100. Tryb „slow decay” z tabeli modułu: jedno wejście stale 1, drugie PWM."""
    a, b = pair
    if invert:
        value = -value
    if value == 0:
        a.duty_u16(FULL)   # oba 1 = hamowanie (robot staje od razu, nie toczy się)
        b.duty_u16(FULL)
        return
    s = min(100, abs(value) * gain)
    s = MIN_START + s * (100 - MIN_START) / 100   # podbicie małych prędkości
    low = int(FULL * (1 - s / 100))               # slow decay: im mniejsze wypełnienie, tym szybciej
    if value > 0:
        a.duty_u16(FULL)
        b.duty_u16(low)
    else:
        a.duty_u16(low)
        b.duty_u16(FULL)


def motors(l, r):
    drive(pins_l, l, INVERT_L, GAIN_L)
    drive(pins_r, r, INVERT_R, GAIN_R)


def coast():
    for p in pins_l + pins_r:
        p.duty_u16(0)      # oba 0 = luz (silniki bez prądu)


coast()
poll = select.poll()
poll.register(sys.stdin, select.POLLIN)
buf = ""
last_cmd = time.ticks_ms()
stopped = True
print("ROBOT PICO gotowy: M <lewy> <prawy>")

while True:
    while poll.poll(0):
        ch = sys.stdin.read(1)
        if ch in "\r\n":
            line, buf = buf.strip(), ""
            parts = line.split()
            if len(parts) == 3 and parts[0].upper() == "M":
                try:
                    l = max(-100, min(100, int(float(parts[1]))))
                    r = max(-100, min(100, int(float(parts[2]))))
                    motors(l, r)
                    stopped = (l == 0 and r == 0)
                    last_cmd = time.ticks_ms()
                    led.toggle()
                except ValueError:
                    pass
        elif len(buf) < 40:
            buf += ch
    if time.ticks_diff(time.ticks_ms(), last_cmd) > TIMEOUT_MS:
        if not stopped:
            motors(0, 0)          # najpierw hamowanie…
            time.sleep_ms(200)
            stopped = True
        coast()                   # …potem luz, żeby silniki nie grzały się na postoju
        led.value(0)
        last_cmd = time.ticks_ms()
    time.sleep_ms(5)
