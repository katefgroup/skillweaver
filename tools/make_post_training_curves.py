#!/usr/bin/env python3
"""Generate the two post-training curves: PT against LST+PT.

Left, the mean end-effector position error; right, the share of predictions
within 1 cm. Each is one plot over the whole run with the last stretch
magnified in the empty corner, because the two things worth seeing live at
different scales: a head start of tens of points at step 100, and a gap of a
couple of points that is still there at the end.

The thin line is every validation pass as logged; the thick one is a centred
mean whose window grows to 15 passes and shrinks to nothing at both ends, so
the first and last points are the logged values and not an average.

Data: tools/post_training_curves.json (validation every 100 steps, cut at the
15,000 steps both runs reached). Re-run after it changes:

    python3 tools/make_post_training_curves.py
"""

import json
import math
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
HTML = os.path.join(os.path.dirname(HERE), "index.html")
DATA = os.path.join(HERE, "post_training_curves.json")

# Same box and baseline as make_realworld_chart.py: the three sit in one row, at about 1:1.
VB_W, VB_H = 372, 312
X0, X1, Y_TOP, Y_BOT = 44, 366, 46, 258
S_MAX = 15000
BUILD = 3.4                      # matches .draw in style.css

CHARTS = [
    dict(id="ptErr", key="err_cm", ylab="Position error (cm)", ymax=6, ticks=range(0, 7),
         title="Mean end-effector position error during post-training",
         zoom=(9000, 0.2, 0.5, (0.2, 0.3, 0.4, 0.5)), box=(150, 66, 206, 112), fmt="%.1f cm", end="%.2f cm",
         first={"PT": (12, 5), "LST+PT": (-1, 36)}, down=True),
    dict(id="ptWithin", key="within_1cm_pct", ylab="Within 1 cm (%)", ymax=100, ticks=range(0, 101, 20),
         title="Share of predicted end-effector positions within 1 cm of the ground truth during post-training",
         zoom=(9000, 90, 100, (90, 95, 100)), box=(150, 122, 206, 108), fmt="%.0f%%", end="%.1f%%",
         first={"PT": (12, 4), "LST+PT": None}, down=False),
]
SERIES = (("PT", "gt"), ("LST+PT", "ours"))


def smooth(y):
    out = []
    for j in range(len(y)):
        w = min(7, j // 3, len(y) - 1 - j)
        out.append(sum(y[j - w:j + w + 1]) / (2 * w + 1))
    return out


def path(pts):
    return " ".join(("M" if i == 0 else "L") + "%.1f %.1f" % p for i, p in enumerate(pts))


def length(pts):
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))


def build(c, d):
    step, ys = d["step"], d[c["key"]]
    fx = lambda s: X0 + s / S_MAX * (X1 - X0)
    fy = lambda v: Y_BOT - v / float(c["ymax"]) * (Y_BOT - Y_TOP)
    last = {n: sum(v for s, v in zip(step, ys[n]) if s >= 14000) / sum(s >= 14000 for s in step) for n in ys}
    L = ['<svg class="chart chart--sm chart--play chart--%s" viewBox="0 0 %d %d" role="img" aria-labelledby="%sTitle %sDesc">'
         % (c["id"], VB_W, VB_H, c["id"], c["id"]),
         '  <title id="%sTitle">%s</title>' % (c["id"], c["title"]),
         '  <desc id="%sDesc">At step 100, %s for PT and %s for LST+PT. Averaged over the last 1,000 of 15,000 steps, %s and %s.</desc>'
         % ((c["id"],) + tuple(c["fmt"] % ys[n][0] for n, _ in SERIES) + tuple(c["end"] % last[n] for n, _ in SERIES)),
         '  <defs>',
         '    <linearGradient id="%sLine" gradientUnits="userSpaceOnUse" x1="%d" y1="0" x2="%d" y2="0">' % (c["id"], X0, X1),
         '      <stop class="g-a" offset="0" />', '      <stop class="g-b" offset="0.6" />', '    </linearGradient>', '  </defs>',
         '  <g class="legend">']
    for x, (n, cls) in zip((X0, X0 + 84), SERIES):
        L += ['    <line class="run run--%s" x1="%d" y1="18.5" x2="%d" y2="18.6" />' % (cls, x, x + 20),
              '    <text class="key" x="%d" y="23">%s</text>' % (x + 28, n)]
    L += ['  </g>', '  <g class="grid">']
    for v in c["ticks"]:
        L += ['    <line class="%s" x1="%d" y1="%.1f" x2="%d" y2="%.1f" />' % ("axis" if v == 0 else "rule", X0, fy(v), X1, fy(v)),
              '    <text class="tick" x="%d" y="%.1f">%d</text>' % (X0 - 7, fy(v) + 4, v)]
    for s in range(0, S_MAX + 1, 3000):
        L.append('    <text class="tick %s" x="%.1f" y="%d">%s</text>' % ("" if s == S_MAX else "tick--mid", fx(s), Y_BOT + 20, "%dk" % (s // 1000) if s else "0"))
    L += ['  </g>',
          '  <text class="ylab" transform="translate(12 %.1f) rotate(-90)">%s</text>' % ((Y_TOP + Y_BOT) / 2, c["ylab"]),
          '  <text class="atitle" x="%.1f" y="%d">Post-training step</text>' % ((X0 + X1) / 2, Y_BOT + 46)]
    sm = {n: smooth(ys[n]) for n in ys}
    for n, cls in SERIES:
        raw = [(fx(s), fy(v)) for s, v in zip(step, ys[n])]
        pts = [(fx(s), fy(v)) for s, v in zip(step, sm[n])]
        # No clear spot beside the upper dot on the second chart, so its value joins the PT label.
        solo = c["first"]["LST+PT"] is not None
        dx, dy = c["first"][n] or (0, 0)
        text = c["fmt"] % ys[n][0]
        if n == "PT":
            text += "" if solo else ' vs. <tspan class="val--ours">%s</tspan>' % (c["fmt"] % ys["LST+PT"][0])
            text += " at step 100"
        L += ['  <path class="run run--%s run--raw pop" d="%s" style="--d:%.1fs" />' % (cls, path(raw), BUILD),
              '  <path class="run run--%s draw" d="%s" style="--len:%.1f" />' % (cls, path(pts), length(pts)),
              '  <g class="pop" style="--d:0.1s">',
              '    <circle class="mark mark--%s" cx="%.1f" cy="%.1f" r="5" />' % (cls, raw[0][0], raw[0][1]),
              *(['    <text class="val val--%s val--start" x="%.1f" y="%.1f">%s</text>' % (cls, raw[0][0] + dx, raw[0][1] + dy, text)] if c["first"][n] else []),
              '  </g>']
    s0, v0, v1, zt = c["zoom"]
    bx, by, bw, bh = c["box"]
    zx = lambda s: bx + (s - s0) / float(S_MAX - s0) * bw
    zy = lambda v: by + bh - (v - v0) / float(v1 - v0) * bh
    # The band being magnified is thinner than a stroke on the error chart: pad it so the frame can be seen.
    fy0, fy1 = fy(v0), fy(v1)
    pad = max(0, (14 - (fy0 - fy1)) / 2)
    fy0, fy1 = fy0 + pad, fy1 - pad
    edge, side = (fy1, by + bh) if c["down"] else (fy0, by)
    L += ['  <g class="pop" style="--d:%.1fs">' % BUILD,
          '    <rect class="zoom-src" x="%.1f" y="%.1f" width="%.1f" height="%.1f" />' % (fx(s0), fy1, X1 - fx(s0), fy0 - fy1),
          '    <path class="zoom-tie" d="M%.1f %.1f L%.1f %.1f M%.1f %.1f L%.1f %.1f" />' % (fx(s0), edge, bx, side, X1, edge, bx + bw, side),
          '    <rect class="zoom-box" x="%d" y="%d" width="%d" height="%d" />' % (bx, by, bw, bh)]
    for v in zt:
        if v not in (v0, v1):
            L.append('    <line class="rule" x1="%d" y1="%.1f" x2="%d" y2="%.1f" />' % (bx, zy(v), bx + bw, zy(v)))
        L.append('    <text class="tick tick--zoom" x="%d" y="%.1f">%s</text>' % (bx - 5, zy(v) + 3.5, ("%g" % v)))
    for n, cls in SERIES:
        k = [i for i, s in enumerate(step) if s >= s0]
        L += ['    <path class="run run--%s run--raw" d="%s" />' % (cls, path([(zx(step[i]), zy(ys[n][i])) for i in k])),
              '    <path class="run run--%s" d="%s" />' % (cls, path([(zx(step[i]), zy(sm[n][i])) for i in k]))]
        above = (n == "PT") == c["down"]
        L.append('    <text class="val val--%s val--end" x="%d" y="%.1f">%s</text>' % (cls, bx + bw - 7, zy(last[n]) + ((-19 if c["down"] else -14) if above else 25), c["end"] % last[n]))
    L += ['    <text class="tick tick--zoom tick--start" x="%d" y="%.1f">last 6k steps</text>' % (bx + 7, by + (bh - 8 if c["down"] else 15)), '  </g>', '</svg>']
    return "\n".join("          " + s for s in L), last


def main():
    d = json.load(open(DATA, encoding="utf-8"))
    html = open(HTML, encoding="utf-8").read()
    for c in CHARTS:
        b = "          <!-- >>> %s CHART: generated by tools/make_post_training_curves.py >>> -->" % c["id"]
        e = "          <!-- <<< %s CHART <<< -->" % c["id"]
        pat = re.compile(re.escape(b) + r".*?" + re.escape(e), re.S)
        if not pat.search(html):
            sys.exit("markers for %s not found in index.html -- insert them first" % c["id"])
        svg, last = build(c, d)
        html = pat.sub(lambda _: "%s\n%s\n%s" % (b, svg, e), html)
        print(c["id"], {n: (d[c["key"]][n][0], round(last[n], 3)) for n in last})
    open(HTML, "w", encoding="utf-8").write(html)


if __name__ == "__main__":
    main()
