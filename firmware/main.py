# Robot – program dla Raspberry Pi Pico 2 (MicroPython)
# Odbiera przez kabel USB polecenia w postaci tekstu:  "M <lewy> <prawy>\n"  (każdy od -100 do 100)
#   M 60 60    – prosto,   M -40 40 – obrót w lewo,   M 0 0 – stop
# Bezpiecznik: jeśli przez 0,5 s nie przyjdzie żadne polecenie, silniki stają.
#
# Połączenia (jak na schemacie):
#   lewy silnik  – GP4 i GP5 (nóżki 6 i 7)
#   prawy silnik – GP6 i GP7 (nóżki 9 i 10)
#   (tak jest połączone w robocie – sprawdzone testem 22.12; inne niż na pierwszym schemacie)
# Pomiar baterii (opcjonalny): dzielnik 2 x 10 kΩ – plus baterii (za włącznikiem) -> 10k -> GP26 (nóżka 31) -> 10k -> GND.
#   Polecenie "B" odsyła napięcie, np. "B 5.12".
#   VCC modułu = 3V3(OUT) (pin 36), GND modułu = GND (pin 3) + minus koszyka baterii

FW_VERSION = "1.3"   # wersja programu – widoczna na stronie testowej po połączeniu

import sys
import select
import time
from machine import Pin, PWM, ADC

# ---------- ustawienia do dopasowania po pierwszym teście ----------
INVERT_L = False   # lewe koło kręci się odwrotnie? zmień na True (albo zamień 2 przewody silnika)
INVERT_R = False   # to samo dla prawego
GAIN_L = 1.00      # robot ściąga w prawo? zmniejsz GAIN_R (np. 0.95); w lewo – zmniejsz GAIN_L
GAIN_R = 1.00
MIN_START = 25     # % – poniżej tego silnik buczy zamiast ruszyć; małe polecenia są podbijane do tej wartości
TIMEOUT_MS = 500   # bez polecenia dłużej niż tyle – stop
PWM_HZ = 20000     # 20 kHz – silniki nie piszczą
BAT_DIV = 2.0      # dzielnik 10k/10k dzieli napięcie przez 2
BAT_CAL = 1.00     # korekta: jeśli miernik pokazuje 5,00 V, a robot 4,90 V – ustaw 5.00/4.90

pins_l = (PWM(Pin(4)), PWM(Pin(5)))
pins_r = (PWM(Pin(6)), PWM(Pin(7)))
for p in pins_l + pins_r:
    p.freq(PWM_HZ)

led = Pin("LED", Pin.OUT)
bat_adc = ADC(26)


def battery():
    """Napięcie baterii w woltach (średnia z 16 pomiarów)."""
    raw = sum(bat_adc.read_u16() for _ in range(16)) / 16
    return raw / 65535 * 3.3 * BAT_DIV * BAT_CAL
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
print("ROBOT PICO v%s gotowy: M <lewy> <prawy>, B = bateria" % FW_VERSION)

while True:
    while poll.poll(0):
        ch = sys.stdin.read(1)
        if ch in "\r\n":
            line, buf = buf.strip(), ""
            parts = line.split()
            if len(parts) == 1 and parts[0].upper() == "V":
                print("ROBOT PICO v%s gotowy" % FW_VERSION)
            elif len(parts) == 1 and parts[0].upper() == "B":
                print("B %.2f" % battery())
            elif len(parts) == 3 and parts[0].upper() == "M":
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
