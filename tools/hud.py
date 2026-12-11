#!/usr/bin/env python3
"""Small always-on-top status box for aircombat (damage, ammunition, ...).

Reads one JSON object per line on stdin, sent by aircombat a few times per
second, and draws it in a borderless window in a corner of the screen.  The
window never takes the keyboard focus.  Ends when stdin closes.

usage: hud.py [+X+Y]   (position, default +20+20)
"""

import json
import queue
import sys
import threading
import tkinter as tk

GREEN = '#7CFF7C'
AMBER = '#FFC040'
RED = '#FF5040'
BG = '#101410'
FONT = ('DejaVu Sans Mono', 11, 'bold')
BIG = ('DejaVu Sans Mono', 14, 'bold')
YELLOW = '#FFFF60'
W = 320

pos = sys.argv[1] if len(sys.argv) > 1 else '+20+20'
root = tk.Tk()
root.overrideredirect(True)          # no frame, no focus from the WM
root.attributes('-topmost', True)
root.configure(bg=BG)
root.geometry(pos)

canvas = tk.Canvas(root, width=W, height=150, bg=BG, highlightthickness=1, highlightbackground='#2E4A2E')
canvas.pack()

q = queue.Queue()


def reader():
    for line in sys.stdin:
        try:
            q.put(json.loads(line))
        except ValueError:
            pass
    q.put(None)


threading.Thread(target=reader, daemon=True).start()


def bar(y, label, frac, color, text):
    canvas.create_text(8, y, text=label, fill=GREEN, font=FONT, anchor='w')
    x0, x1 = 70, W - 70
    canvas.create_rectangle(x0, y - 7, x1, y + 7, outline='#2E4A2E')
    canvas.create_rectangle(x0, y - 7, x0 + (x1 - x0) * max(0.0, min(1.0, frac)), y + 7, outline='', fill=color)
    canvas.create_text(W - 8, y, text=text, fill=GREEN, font=FONT, anchor='e')


def draw(s):
    canvas.delete('all')
    y = 14
    if s.get('msg'):
        canvas.create_text(8, y, text=s['msg'], fill=AMBER, font=FONT, anchor='w')
        y += 20
    if 'hp' in s:
        hp = s['hp']
        bar(y, 'HULL', hp, GREEN if hp > 0.6 else AMBER if hp > 0.3 else RED, f'{round(hp * 100)}%')
        y += 20
    if 'ammo' in s:
        frac = s['ammo'] / max(1, s.get('ammoMax', 1))
        bar(y, 'AMMO', frac, GREEN if frac > 0.25 else AMBER if frac > 0 else RED, str(s['ammo']))
        y += 20
    line = []
    if s.get('missiles') is not None:
        line.append(f"MSL {s['missiles']}  FLR {s.get('flares', 0)}")
    if s.get('wing'):
        line.append(f"WING {s['wing']}")
    if s.get('bandits'):
        line.append(f"BANDITS {s['bandits']}")
    if s.get('kills') is not None:
        line.append(f"KILLS {s['kills']}")
    if line:
        canvas.create_text(8, y, text='  '.join(line), fill=GREEN, font=FONT, anchor='w')
        y += 20
    if s.get('target'):
        canvas.create_text(8, y, text=s['target'], fill=GREEN, font=FONT, anchor='w')
        y += 20
    if s.get('warn'):
        canvas.create_text(8, y, text=s['warn'], fill=RED, font=FONT, anchor='w')
        y += 20
    if s.get('hit'):
        canvas.create_text(8, y + 2, text=s['hit'], fill=YELLOW, font=BIG, anchor='w')
        y += 26
    canvas.configure(height=y)


def poll():
    last = None
    while True:
        try:
            s = q.get_nowait()
        except queue.Empty:
            break
        if s is None:
            root.destroy()
            return
        last = s
    if last is not None:
        draw(last)
    root.after(100, poll)


def keep_on_top():
    # a fullscreen game raised later would cover us: raise again regularly
    root.lift()
    root.after(1000, keep_on_top)


draw({'msg': 'aircombat'})
root.after(100, poll)
root.after(1000, keep_on_top)
root.mainloop()
