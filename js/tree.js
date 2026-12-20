// Replays a recorded search over the static SVG tree in #tree.
//
// The tree, every clip and every number come from tools/make_tree_replay.py;
// nothing is simulated here. With JS off the finished tree is simply shown.
//
// Each iteration runs seven phases -- select, retrieve, the planner's two layers
// (choose a skill, then its parameters), execute, verify, back up -- and a last
// chapter plays the accepted path. render() derives the whole
// figure from (chapter, phase, open, exploring), so any jump needs no history.
(function () {
  const PHASES = [
    ['select', 'Select', 1800],
    ['retrieve', 'Retrieve', 2200],                   // longer the first time, see hold()
    ['skill', 'Skill', 4200],
    ['ground', 'Parameters', 5600],                   // shorter for a pick, see hold()
    ['execute', 'Execute', 9000],                     // cap; normally ends with the clips
    ['verify', 'Verify', 4400],
    ['backup', 'Back up', 1800],
  ];
  const AT = Object.fromEntries(PHASES.map((p, k) => [p[0], k]));
  const SPEEDS = [1, 2, 4];

  const el = (tag, cls, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  };
  const button = (cls, html, label, onclick) => {
    const b = el('button', cls, html);
    b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    b.addEventListener('click', onclick);
    return b;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];

  // One replay at a time: the card showing most of itself plays, the rest wait.
  const players = [];
  let lead = null;
  const conduct = () => {
    const best = players.filter((p) => p.share >= 0.3).sort((a, b) => b.tall - a.tall)[0] || null;
    if (best === lead) return;
    lead = best;
    players.forEach((p) => p.auto(p === lead));
  };

  document.querySelectorAll('[data-tree-replay]').forEach((root) => {
    const blob = root.querySelector('.ts-data');
    const tree = root.querySelector('.ts-tree');
    if (!blob || !tree) return;
    const data = JSON.parse(blob.textContent);
    const { nodes, iters, solution, memory, pos, side: S, notes: NOTES } = data;
    const depthOf = (it) => nodes[it.kids[0]].depth;
    // The memory a step answers to, when there is one to point at.
    const heedOf = (it, phase) => (data.heeds[depthOf(it)] || {})[phase] || null;
    const recalledBy = (it) => [...new Set(it.kids.flatMap((i) => nodes[i].recalled))];
    const LAST = iters.length;                        // the accepted-path chapter
    const svg = tree.querySelector('.ts-svg');
    const link = svg.querySelector('.ts-link');
    const memCard = tree.querySelector('.ts-mem');
    const gNode = {}, gEdge = {}, stat = {}, bornIn = { 0: -1 };
    svg.querySelectorAll('[data-node]').forEach((g) => {
      gNode[g.dataset.node] = g;
      stat[g.dataset.node] = [...g.querySelectorAll('.ts-node__stat tspan')];
    });
    svg.querySelectorAll('[data-edge]').forEach((g) => { gEdge[g.dataset.edge] = g; });
    iters.forEach((it, k) => it.kids.forEach((i) => { bornIn[i] = k; }));
    const accepted = Object.values(nodes).filter((n) => n.tone === 'goal').length;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    /* ---------- state ---------- */
    let ch = 0, ph = 0, playing = false, held = still, near = false, speed = 2;
    let open = null;                                  // a node id, or 'memory'
    let exploring = false;
    let leaf = null;                                  // the page of a node's card last read
    let timer = null, due = 0, left = 0;

    /* ---------- pieces ---------- */
    const video = (src, poster, label) => {
      const v = el('video');
      v.muted = true;
      v.playsInline = true;
      v.setAttribute('muted', '');
      v.setAttribute('playsinline', '');
      v.preload = 'none';
      v.poster = poster;
      v.dataset.src = src;
      v.width = v.height = 256;
      v.setAttribute('aria-label', label);
      return v;
    };
    // Fetched whole, at high priority: these clips are under 120 KB each, and as
    // ordinary media requests they queue behind every autoplaying video above.
    const cache = {};
    const fill = (v) => {
      if (!v.dataset.src) return;
      const src = v.dataset.src;
      delete v.dataset.src;
      v.preload = 'auto';
      cache[src] = cache[src] || fetch(src, { priority: 'high' })
        .then((r) => (r.ok ? r.blob() : Promise.reject(r.status)))
        .then((b) => URL.createObjectURL(b))
        .catch(() => src);
      cache[src].then((url) => {
        v.src = url;
        if (v.dataset.go) run(v);
      });
    };
    const run = (v) => {
      v.playbackRate = v.defaultPlaybackRate = speed;
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    };
    const verdict = (n) => `<span class="ts-score ts-score--${n.tone}"><i style="width:${n.score}%"></i></span>`
      + `<b class="ts-num ts-num--${n.tone}">${n.before} &rarr; ${n.score}</b>`;
    const goalAt = (n) => (n.target
      ? `<span class="ts-target">target (${n.target.map((x) => x.toFixed(2)).join(', ')}) m</span>` : '');
    const entry = (k) => {
      const e = memory.entries[k];
      return `<div class="ts-entry"><h5>${esc(cap(k))}</h5><p>${esc(e.text)}</p>`
        + `<p class="ts-entry__uses">Guides ${e.uses.map((u) => `<b>${esc(u)}</b>`).join('')}</p></div>`;
    };
    /* Where the planner aimed, drawn over an image or clip of the front view: its
       own partition of the surface in memory violet, its target in amber. `crop`
       zooms to the marked region and adds the labels. */
    const pts = (a) => a.map((p) => p.join()).join(' ');
    const drawing = (n, labels) => {
      const m = n.mark;
      if (m.box) return `<rect class="ts-aim" x="${m.box[0]}" y="${m.box[1]}" width="${m.box[2]}" height="${m.box[3]}" rx="8" />`;
      return `<polygon class="ts-surface" points="${pts(m.surface)}" />${m.lines.map(([name, a, b]) => (
        `<path class="ts-split" d="M${a} L${b}" />${labels && name
          ? `<text class="ts-split__t" x="${b[0]}" y="${b[1] + (m.foot ? 17 : Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 34 : 24)}">${name}</text>` : ''}`)).join('')}`
        + `<polygon class="ts-aim${m.foot ? '' : ' ts-aim--pose'}" points="${pts(m.ring)}" />${!m.foot ? '' : `<path class="ts-aim ts-aim--pin" d="M${m.foot} L${m.head}" />`
        + `<circle class="ts-aim__dot" cx="${m.head[0]}" cy="${m.head[1]}" r="${labels ? 4 : 6}" />`}`;
    };
    const overlay = (n) => `<svg class="ts-over" viewBox="0 0 512 512" aria-hidden="true">${drawing(n)}</svg>`;
    const closeup = (n) => {
      const m = n.mark, z = !m.box && data.zoom, side = m.box ? 220 : z ? z[2] : 176;
      const cx = m.box ? m.box[0] + m.box[2] / 2 : (m.surface[0][0] + m.surface[2][0]) / 2;
      const cy = m.box ? m.box[1] + m.box[3] / 2 : m.surface[0][1] + 34;
      const at = (c) => Math.max(0, Math.min(512 - side, c - side / 2));
      return `<svg class="ts-zoom" viewBox="${z ? z[0] : at(cx)} ${z ? z[1] : at(cy)} ${side} ${side}" role="img" aria-label="${esc(n.plan.how)}">`
        + `<image href="${nodes[n.parent].img}" width="512" height="512" />${drawing(n, true)}</svg>`;
    };
    // Clips of a placement are framed on the surface it aims at; the arm, the
    // target and a toppled pot all stay in view.
    const framed = (n, ...layers) => {
      const f = el('span', 'ts-frame');
      if (n.target) {
        const [x, y, w] = data.frame;
        f.style.cssText = `width:${51200 / w}%;left:${-100 * x / w}%;top:${-100 * y / w}%`;
      }
      f.append(...layers);
      f.insertAdjacentHTML('beforeend', overlay(n));
      const shot = el('span', 'ts-cand__clip');
      shot.append(f);
      return shot;
    };
    const quote = (list) => `&ldquo;${list.map((q) => esc(q)
      .replace(/[^.]*?\b((?:the |provided )*(?:partitioning )?guidance)\b/i, (s, g) => s.replace(g, `<mark>${g}</mark>`)))
      .join(' &hellip; ')}&rdquo;`;
    const skillName = (f) => cap(f.replace(/_/g, ' '));
    const heed = (k) => `<p class="ts-heed"><span>Memory in the prompt</span>${esc(cap(k))}</p>`;
    const library = (keys) => `<ul class="ts-lib">${memory.library.map((k) => (
      `<li class="${keys.includes(k) ? 'is-hit' : ''}">${esc(cap(k))}</li>`)).join('')}</ul>`;

    /* ---------- side panel ---------- */
    const side = el('div', 'ts-side');
    const head = el('div', 'ts-head');
    const title = el('p', 'ts-head__title');
    const note = el('p', 'ts-head__note');
    const strip = el('ol', 'ts-phases');
    PHASES.forEach((p, k) => {
      const li = el('li');
      li.append(button('', p[1], null, () => go(ch === LAST ? 0 : ch, k)));
      strip.append(li);
    });
    head.append(title, note, strip);
    const stage = el('div', 'ts-stage');
    side.append(head, stage);

    // Select: the state being expanded, and the UCB comparison that led to it.
    const picks = iters.map((it) => {
      const leaf = it.path[it.path.length - 1];
      const rows = it.path.slice(1).map((c, d) => {
        const opts = nodes[it.path[d]].kids.filter((i) => it.ucb[i] !== undefined);
        return `<li><span>Level ${d + 1}</span>${opts.map((i) => (
          `<b class="${i === c ? 'is-pick' : ''}">${it.ucb[i].toFixed(2)}</b>`)).join('')}</li>`;
      }).join('');
      const g = el('div', 'ts-pick', `<img src="${nodes[leaf].img}" width="384" height="384" alt="" />`
        + `<p class="ts-cand__goal">${leaf === 0 ? 'Expand the initial state'
          : 'Highest UCB at each level, down to the state to expand'}</p>`
        + (rows ? `<ol class="ts-ucb">${rows}</ol>` : ''));
      stage.append(g);
      return g;
    });

    // Retrieve: what the selector pulled for this expansion.
    const recalls = iters.map((it) => {
      const keys = recalledBy(it);
      const g = el('div', `ts-recall${keys.length > 2 ? ' ts-recall--many' : ''}`, `<p class="ts-cand__goal">The selector reads the task and the latest reflection,`
        + ` and retrieves ${keys.length} of ${memory.library.length} memories</p>${keys.map(entry).join('')}`);
      g.append(button('ts-used', `See all ${memory.library.length} entries`, null, inspectMemory));
      stage.append(g);
      return g;
    });

    // The planner, layer 1: which skill. One row per proposal, left to right.
    const link2 = (e, i) => {
      e.addEventListener('pointerenter', () => gNode[i].classList.add('is-hover'));
      e.addEventListener('pointerleave', () => gNode[i].classList.remove('is-hover'));
      return e;
    };
    const chooses = iters.map((it) => {
      const used = it.kids.map((i) => nodes[i].fn);
      const g = el('div', 'ts-plan', `<p class="ts-cand__goal">Layer 1. The VLM picks a skill for the next subgoal</p>`
        + `<ul class="ts-menu">${data.skills.map((f) => (
          `<li class="${used.includes(f) ? 'is-pick' : ''}">${esc(skillName(f))}</li>`)).join('')}</ul>`
        + (heedOf(it, 'skill') ? heed(heedOf(it, 'skill')) : ''));
      it.kids.forEach((i) => {
        g.append(link2(button('ts-say', `<b>${esc(nodes[i].subgoal)}</b><q>${quote(nodes[i].plan.skill)}</q>`,
          null, () => inspect(i)), i));
      });
      stage.append(g);
      return g;
    });

    // Layer 2: that skill's parameters, drawn where they point.
    const grounds = iters.map((it) => {
      const placing = Boolean(nodes[it.kids[0]].target);
      const g = el('div', 'ts-plan', `<p class="ts-cand__goal">Layer 2. The VLM grounds its parameters: ${
        esc(data.asks[depthOf(it)])}</p>${heedOf(it, 'ground') ? heed(heedOf(it, 'ground')) : ''}`);
      it.kids.forEach((i) => {
        const n = nodes[i];
        g.append(link2(button('ts-cand', `<span class="ts-cand__clip">${closeup(n)}</span><span class="ts-cand__body">`
          + `<span class="ts-cand__goal">${esc(n.plan.how)}</span>${placing ? `<span class="ts-cand__act">${goalAt(n)}</span>` : ''}`
          + (n.plan.point.length ? `<q>${quote(n.plan.point)}</q>` : `<q class="ts-plain">${esc(n.subgoal)}</q>`)
          + '</span>', `Inspect: ${n.subgoal}`, () => inspect(i)), i));
      });
      stage.append(g);
      return g;
    });

    // Execute and after: the proposed skills side by side.
    const groups = iters.map((it) => {
      const g = el('div', `ts-cands${it.kids.length < 3 ? ' ts-cands--few' : ''}`);
      it.kids.forEach((i) => {
        const n = nodes[i];
        const card = button(`ts-cand ts-cand--${n.tone}`, '', `Inspect: ${n.subgoal}`, () => inspect(i));
        const v = video(n.clip, nodes[n.parent].img, n.subgoal);
        // The recorded end state covers the clip once it has been executed: it
        // is sharper, and right even if the clip never loaded.
        const after = el('img');
        after.src = n.img;
        after.alt = '';
        const thumb = gNode[i].querySelector('image').getAttribute('href');
        after.style.background = `center / cover url(${thumb})`;       // until it arrives
        card.append(framed(n, v, after), el('span', 'ts-cand__body',
          `<span class="ts-cand__act"><span class="ts-chip">${esc(n.skill)}</span>${
            n.target ? `<span class="ts-echo">${esc(n.plan.how)}</span>` : ''}</span>`
          + `<span class="ts-cand__goal">${esc(n.subgoal)}</span>`
          + `<span class="ts-cand__verdict"><span class="ts-cand__score">${verdict(n)}</span>`
          + `<span class="ts-cand__why">${esc(n.why)}</span></span>`));
        g.append(link2(card, i));
      });
      stage.append(g);
      return { el: g, clips: [...g.querySelectorAll('video')] };
    });

    // The accepted path, played through.
    const win = el('div', 'ts-final');
    const film = video(solution.src, nodes[solution.path[0]].img, 'The accepted trajectory, start to finish');
    const filmBox = el('div', 'ts-final__clip');
    filmBox.append(film);
    filmBox.insertAdjacentHTML('beforeend', solution.path.map((i) => overlay(nodes[i])).join(''));
    const aims = [...filmBox.querySelectorAll('.ts-over')];
    const aimAt = (k) => aims.forEach((a, j) => a.classList.toggle('is-off', j !== k));
    aimAt(0);
    const steps = el('ol', 'ts-steps');
    solution.path.forEach((i, k) => {
      const li = el('li');
      li.append(button('ts-step', `<span class="ts-chip">${esc(nodes[i].skill)}</span>${esc(nodes[i].subgoal)}`, null,
        () => { film.currentTime = solution.cuts[k] + 0.02; setPlaying(true); }));
      steps.append(li);
    });
    win.append(filmBox, steps);
    stage.append(win);

    const card = el('div', 'ts-inspect');
    stage.append(card);

    /* ---------- controls ---------- */
    const bar = el('div', 'ts-bar');
    const playBtn = button('ts-play', '', 'Play', toggle);
    const prev = button('ts-nudge', '&#8249;', 'Previous step', () => step(-1));
    const fwd = button('ts-nudge', '&#8250;', 'Next step', () => step(1));
    const track = el('div', 'ts-track');
    const segs = [...iters.keys(), LAST].map((k) => {
      const b = button('ts-seg', `<i></i><span>${k === LAST ? 'Solution' : `Iter ${k + 1}`}</span>`,
        k === LAST ? 'Show the accepted path' : `Go to iteration ${k + 1}`,
        () => { if (!dragged) go(k, 0); });
      track.append(b);
      return b;
    });
    const knob = el('span', 'ts-knob');
    track.append(knob);
    const rate = button('ts-tool', `${speed}&times;`, 'Playback speed', () => {
      speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
      rate.innerHTML = `${speed}&times;`;
      root.querySelectorAll('video').forEach((v) => { v.playbackRate = speed; });
      if (playing && ch !== LAST) arm(due - performance.now());
    });
    const free = button('ts-tool ts-tool--main', 'Explore the tree', null, () => {
      if (exploring) leave(); else inspect(0, true);
    });
    bar.append(playBtn, prev, fwd, track, rate, free);

    const main = el('div', 'ts-main');
    tree.replaceWith(main);
    main.append(tree, side);
    main.before(bar);                                 // above, so it is never below the fold
    tree.append(el('p', 'ts-hint', 'Hover a node to preview its clip, click to inspect it'));
    root.classList.add('is-live');

    /* ---------- hover preview ---------- */
    const peek = el('div', 'ts-peek');
    tree.append(peek);
    function showPeek(i) {
      const n = nodes[i];
      if (!n.clip || open === i) return;
      const v = video(n.clip, nodes[n.parent].img, n.subgoal);
      v.loop = true;
      v.dataset.go = '1';
      peek.replaceChildren(framed(n, v), el('p', 'ts-cand__goal', esc(n.subgoal)), el('p', 'ts-cand__score', verdict(n)));
      fill(v);
      const t = tree.getBoundingClientRect(), b = gNode[i].getBoundingClientRect();
      const w = 208, h = peek.offsetHeight || 290;
      const right = b.right - t.left + 12;
      peek.style.left = `${right + w > t.width ? b.left - t.left - w - 12 : right}px`;
      peek.style.top = `${Math.max(0, Math.min(t.height - h, b.top - t.top - 40))}px`;
      peek.classList.add('is-on');
    }
    function hidePeek() {
      peek.classList.remove('is-on');
      peek.querySelectorAll('video').forEach((v) => { delete v.dataset.go; v.pause(); });
    }

    /* ---------- drawing ---------- */
    function aim(i) {                                 // memory card -> node
      const [x0, y0, x1, y1] = data.card, [nx, ny] = pos[i];
      if (nx > x0 && ny > y0 - S * 1.5) {             // right above the card
        link.setAttribute('d', `M${nx},${y0} L${nx},${ny + S / 2 + 5}`);
        return;
      }
      if (ny + S / 2 + 56 > y1) {                     // level with its foot
        link.setAttribute('d', `M${x0},${ny} L${nx + S / 2 + 5},${ny}`);
        return;
      }
      if (ny > y0 - S * 1.5) {                        // beside the card: run through the gap under the row
        const sy = Math.max(y0 + 20, ny + S / 2 + 56), ex = nx + S / 2 + 4, ey = ny + S / 2 + 4;
        link.setAttribute('d', `M${x0},${sy} C${Math.max(ex, x0 - 56)},${sy} ${ex + (ex > x0 - 56 ? 0 : 8)},${ey + 46} ${ex},${ey}`);
        return;
      }
      const ex = nx + S / 2 + 3, ey = ny + S / 4;
      const sx = ex > x0 + 30 ? (x0 + x1) / 2 : x0 + 34;
      link.setAttribute('d', `M${sx},${y0} C${sx},${y0 - 60} ${ex + 70},${ey + 10} ${ex},${ey}`);
    }

    function render() {
      const final = ch === LAST && !exploring;
      const phase = exploring ? 'explore' : final ? 'final' : PHASES[ph][0];
      const it = iters[Math.min(ch, LAST - 1)];
      const all = final || exploring;
      const fresh = new Set(all ? [] : it.kids);
      const path = new Set(it.path.map(String));
      const last = iters[LAST - 1].stats;
      const done = all ? last : phase === 'backup' ? it.stats : (ch ? iters[ch - 1].stats : { 0: [0, 0] });
      const before = !all && ph < AT.execute;
      const proposed = phase === 'skill' || phase === 'ground';
      const leafId = it.path[it.path.length - 1];
      const lit = new Set();                          // the way down to an inspected node
      if (exploring && typeof open === 'number') {
        for (let i = open; i !== null; i = nodes[i].parent) lit.add(String(i));
      }
      root.dataset.phase = phase;

      Object.keys(nodes).forEach((i) => {
        const isNew = fresh.has(+i);
        const shown = all || bornIn[i] < ch || (isNew && ph >= AT.skill);
        const g = gNode[i], onPath = !all && path.has(i);
        const won = data.wins.includes(+i);
        g.classList.toggle('is-off', !shown);
        g.classList.toggle('is-running', isNew && phase === 'execute');
        g.classList.toggle('is-ghost', isNew && proposed);
        g.classList.toggle('is-path', onPath && (phase === 'select' || phase === 'backup'));
        g.classList.toggle('is-leaf', !all && +i === leafId && phase !== 'backup');
        g.classList.toggle('is-dim', final && !won && i !== '0');
        g.classList.toggle('is-open', open === +i);
        g.setAttribute('tabindex', shown ? '0' : '-1');
        const u = phase === 'select' ? it.ucb[i] : undefined;
        const lines = u !== undefined ? ['UCB', u.toFixed(2)]
          : done[i] ? [`N ${done[i][0]}`, `Q ${done[i][1].toFixed(2)}`] : ['', ''];
        stat[i].forEach((t, k) => { t.textContent = lines[k]; });
        stat[i][0].parentNode.classList.toggle('is-ucb', u !== undefined);

        const e = gEdge[i];
        if (!e) return;
        e.classList.toggle('is-off', !shown);
        e.classList.toggle('is-new', isNew && phase === 'execute');
        e.classList.toggle('is-ghost', isNew && proposed);
        e.classList.toggle('is-select', onPath && phase === 'select');
        e.classList.toggle('is-backup', phase === 'backup' && (onPath || isNew));
        e.classList.toggle('is-final', final && won);
        e.classList.toggle('is-lit', lit.has(i));
        e.classList.toggle('is-dim', final && !won);
      });

      const recalling = phase === 'retrieve';
      const heeded = proposed ? heedOf(it, phase) : null;
      const recalled = recalledBy(it);
      if (recalling) aim(leafId);
      if (heeded) aim(pos[it.kids[1]][0] > data.card[0] ? it.kids[1] : it.kids[it.kids.length - 1]);
      link.classList.toggle('is-on', recalling || Boolean(heeded));
      memCard.classList.toggle('is-on', recalling || Boolean(heeded) || open === 'memory');
      memCard.querySelectorAll('li').forEach((li) => {
        // Still in force afterwards: the parameters' rule while the skill runs, and
        // the verifier's, whose prompt carries memories too, while it judges.
        const now = proposed || phase === 'execute' || phase === 'verify' ? heedOf(it, phase) : null;
        const key = li.dataset.memory;
        li.classList.toggle('is-lit', now ? key === now : open === 'memory' || (recalling && recalled.includes(key)));
      });

      title.innerHTML = exploring ? 'Explore the tree' : final ? `${WORDS[accepted]} accepted trajector${accepted === 1 ? 'y' : 'ies'}`
        : `Iteration ${ch + 1}<span> / ${LAST}</span>`;
      note.textContent = exploring
        ? 'Click any node, or move with the arrow keys. Every edge is a skill that was actually executed.'
        : final ? `${accepted === 2 ? 'Both reach' : 'Each reaches'} a score of 100. One is played here from start to finish; it is ${
          WORDS[solution.path.length].toLowerCase()} verified edges joined end to end.`
          : NOTES[ch] || '';
      [...strip.children].forEach((li, k) => {
        li.classList.toggle('is-on', !all && k === ph);
        li.classList.toggle('is-done', all || k < ph);
      });
      const at = (k, want) => open === null && !all && k === ch && want;
      picks.forEach((g, k) => g.classList.toggle('is-on', at(k, phase === 'select')));
      recalls.forEach((g, k) => g.classList.toggle('is-on', at(k, recalling)));
      chooses.forEach((g, k) => g.classList.toggle('is-on', at(k, phase === 'skill')));
      grounds.forEach((g, k) => g.classList.toggle('is-on', at(k, phase === 'ground')));
      groups.forEach((g, k) => g.el.classList.toggle('is-on', at(k, !before)));
      win.classList.toggle('is-on', open === null && final);
      card.classList.toggle('is-on', open !== null);

      segs.forEach((b, k) => {
        b.classList.toggle('is-done', k < ch);
        b.classList.toggle('is-on', k === ch);
        if (k === ch) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
      });
      const frac = ch === LAST ? 1 : (ph + 1) / PHASES.length;
      segs[ch].firstChild.style.setProperty('--at', frac);
      knob.style.left = `${segs[ch].offsetLeft + segs[ch].offsetWidth * frac}px`;
      playBtn.classList.toggle('is-playing', playing);
      playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
      free.textContent = exploring ? 'Back to replay' : 'Explore the tree';
      free.classList.toggle('is-on', exploring);
    }

    /* ---------- playback ---------- */
    const clipsNow = () => {
      if (open !== null) return [];
      if (ch === LAST) return [film];
      return PHASES[ph][0] === 'execute' ? groups[ch].clips : [];
    };
    const hold = () => {
      const placing = Boolean(nodes[iters[ch].kids[0]].target);
      if (ph === AT.retrieve && ch === 0) return 6000;
      if (ph === AT.ground && placing && ch === 1) return 8000;             // the first placement
      if (ph === AT.ground && !placing) return 2800;
      return PHASES[ph][2];
    };

    /* Put the visible clips where this phase expects them. */
    function cue() {
      groups.forEach((g, k) => g.clips.forEach((v) => {
        v.pause();
        if (k !== ch) return;
        if (ph <= AT.execute) { if (v.currentTime) v.currentTime = 0; }
      }));
      film.pause();
      if (ch === LAST && film.currentTime) film.currentTime = 0;
    }
    function arm(ms) {
      clearTimeout(timer);
      due = performance.now() + ms;
      left = ms;
      timer = setTimeout(next, ms);
    }
    /* Clips that are still downloading hold the phase, up to a limit, and then
       all start together; otherwise the replay would move on without them. */
    function start(waited = 0) {
      const now = clipsNow();
      if (ch !== LAST && now.some((v) => v.readyState < 3 && !v.error) && waited < 15000) {
        clearTimeout(timer);
        due = performance.now() + left;
        timer = setTimeout(() => start(waited + 200), 200);
        return;
      }
      now.forEach((v) => { if (!v.ended) run(v); });
      if (ch !== LAST) arm(left);
    }
    function stop() {
      clearTimeout(timer);
      left = Math.max(300, due - performance.now());
      [film, ...groups.flatMap((g) => g.clips)].forEach((v) => v.pause());
    }
    function load() {                                 // this chapter and the next
      [ch, ch + 1].forEach((k) => {
        if (k <= LAST) (k < LAST ? groups[k].clips : [film]).forEach(fill);
      });
    }
    function enter() {
      clearTimeout(timer);
      left = ch === LAST ? 0 : hold() * (PHASES[ph][0] === 'execute' ? 2 / speed : 1);
      due = performance.now() + left;
      if (near) load();
      cue();
      render();
      if (playing) start();
    }
    function next() {
      if (ch === LAST) return;
      if (ph < PHASES.length - 1) ph += 1;
      else { ch += 1; ph = 0; }
      enter();
    }
    function go(c, p) {
      closeCard();
      exploring = false;
      ch = c;
      ph = c === LAST ? 0 : p;
      enter();
    }
    function step(d) {
      held = true;
      setPlaying(false);
      const n = PHASES.length;
      const k = Math.max(0, Math.min(LAST * n, (ch === LAST ? LAST * n : ch * n + ph) + (exploring ? 0 : d)));
      go(Math.floor(k / n), k % n);
    }
    function setPlaying(on) {
      if (on === playing) return;
      playing = on;
      if (on) start(); else stop();
      render();
    }
    function toggle() {
      held = playing;
      if (!playing) players.forEach((p) => { if (p !== me) p.auto(false); });
      if (!playing && (open !== null || exploring)) { closeCard(); exploring = false; }
      if (!playing && ch === LAST && film.ended) go(0, 0);
      setPlaying(!playing);
    }

    groups.forEach((g, k) => g.clips.forEach((v) => {
      v.addEventListener('ended', () => {
        if (playing && k === ch && PHASES[ph][0] === 'execute' && g.clips.every((c) => c.ended)) arm(350);
      });
    }));
    film.addEventListener('timeupdate', () => {
      const t = film.currentTime;
      [...steps.children].forEach((li, k) => {
        const end = solution.cuts[k + 1] === undefined ? Infinity : solution.cuts[k + 1];
        const now = t >= solution.cuts[k] && t < end;
        li.classList.toggle('is-on', now);
        if (now) aimAt(k);
      });
    });
    film.addEventListener('ended', () => { if (ch === LAST) { playing = false; held = true; render(); } });

    /* ---------- dragging the timeline ---------- */
    let dragged = false, grab = null;
    const seek = (x) => {
      const k = segs.findIndex((b) => x <= b.getBoundingClientRect().right);
      const c = k < 0 ? LAST : k;
      const b = segs[c].getBoundingClientRect();
      const p = Math.max(0, Math.min(PHASES.length - 1, Math.floor((x - b.left) / b.width * PHASES.length)));
      if (c !== ch || (c !== LAST && p !== ph)) go(c, p);
    };
    track.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      grab = { x: e.clientX, was: playing };
      dragged = false;
    });
    window.addEventListener('pointermove', (e) => {
      if (!grab) return;
      if (!dragged && Math.abs(e.clientX - grab.x) < 5) return;
      if (!dragged) { dragged = true; root.classList.add('is-dragging'); setPlaying(false); }
      seek(e.clientX);
    });
    const release = () => {
      if (!grab) return;
      const { was } = grab;
      grab = null;
      if (!dragged) return;
      root.classList.remove('is-dragging');
      if (was) setPlaying(true); else held = true;
      setTimeout(() => { dragged = false; }, 0);      // after the click this ends with
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);

    /* ---------- inspecting ---------- */
    const back = () => button('ts-back', exploring ? '&larr; Back to replay' : '&larr; Resume replay', null, leave);
    function leave() {
      closeCard();
      exploring = false;
      render();
      held = false;
      setPlaying(true);
    }
    function hush() {
      held = true;
      setPlaying(false);
      hidePeek();
      closeCard();
    }
    function inspect(i, explore) {
      hush();
      i = +i;
      open = i;
      if (explore) exploring = true;
      const n = nodes[i];
      const crumbs = [];
      for (let k = i; k !== null; k = nodes[k].parent) crumbs.unshift(k);
      const nav = el('nav', 'ts-crumbs');
      nav.setAttribute('aria-label', 'Path from the initial state');
      crumbs.forEach((k) => {
        const b = button(`ts-crumb${k === i ? ' is-on' : ''}`, k ? esc(nodes[k].skill) : 'Start', null, () => inspect(k));
        nav.append(b);
      });
      const box = el('div', 'ts-inspect__clip');
      if (n.clip) {
        const v = video(n.clip, nodes[n.parent].img, n.subgoal);
        v.controls = true;
        v.loop = true;
        if (!still) v.dataset.go = '1';
        box.append(v);
        box.insertAdjacentHTML('beforeend', overlay(n));
        fill(v);
      } else {
        const im = el('img');
        im.src = n.img;
        im.alt = data.initial;
        box.append(im);
      }
      const body = el('div', 'ts-inspect__body', n.clip
        ? `<p class="ts-cand__act"><span class="ts-chip">${esc(n.skill)}</span>${goalAt(n)}</p>`
          + `<p class="ts-cand__goal">${esc(n.subgoal)}</p><p class="ts-cand__score">${verdict(n)}</p>`
        : '<p class="ts-cand__goal">Initial state</p><p class="ts-cand__why">Every iteration starts its selection here. Open any other node to read what the planner, the verifier and the memory contributed to it.</p>');
      const kids = n.kids.filter((k) => !gNode[k].classList.contains('is-off') || exploring);
      if (kids.length) {
        const row = el('div', 'ts-kids', '<span>Tried next</span>');
        kids.forEach((k) => row.append(button(`ts-kid ts-num--${nodes[k].tone}`,
          `${esc(nodes[k].skill)} ${nodes[k].score}`, nodes[k].subgoal, () => inspect(k))));
        body.append(row);
      }
      const top = el('div', 'ts-inspect__top');
      top.append(box, body);
      card.append(...(exploring ? [] : [back()]), nav, top);      // the bar has the way back
      const pages = [];
      if (n.plan) {
        const more = (text) => `<details><summary>Full reasoning</summary><p>${esc(text)}</p></details>`;
        pages.push(['Planner', el('div', 'ts-reflect ts-layers', `<h5>1. Skill: ${esc(skillName(n.fn))}</h5><q>${quote(n.plan.skill)}</q>${more(n.plan.why)}`
          + `<h5>2. Parameters: ${esc(n.plan.how)}</h5>${n.plan.point.length ? `<q>${quote(n.plan.point)}</q>` : ''}${more(n.plan.ground)}`)]);
        const c = n.check;
        const call = (ok, yes, no) => `<b class="ts-call ts-call--${ok ? 'yes' : 'no'}">${ok ? yes : no}</b>`;
        pages.push(['Verifier', el('div', 'ts-reflect ts-layers',
          `<h5>1. Subgoal verifier: this step</h5><p class="ts-calls">${call(c.done, 'Subgoal completed', 'Subgoal not completed')}${
            call(c.safe, 'Safe', 'Unsafe')}</p><p>${esc(c.saw)}</p><details><summary>Full report</summary><p>${esc(c.text)}</p></details>`
          + `<h5>2. Progress verifier: the branch so far</h5><p><b class="ts-num ts-num--${n.tone}">${n.before} &rarr; ${n.score}</b> &ensp;${esc(n.why)}</p>`
          + `<h5>Reflection, passed to the next planning step</h5>${
            n.reflection.split(/\n\s*\n/).map((p) => `<p>${esc(p)}</p>`).join('')}`)]);
        pages.push(['Memory', el('div', 'ts-recall', n.recalled.map(entry).join(''))]);
        // Opens on what the replay was showing, then stays on the page last chosen.
        const turn = (name) => {
          pages.forEach(([p, e], k) => {
            e.hidden = p !== name;
            tabs.children[k].classList.toggle('is-on', p === name);
            tabs.children[k].setAttribute('aria-pressed', String(p === name));
          });
        };
        const tabs = el('div', 'ts-pages');
        pages.forEach(([p]) => tabs.append(button('', p, null, () => { leaf = p; turn(p); })));
        card.append(tabs, ...pages.map((p) => p[1]));
        turn(leaf || (!exploring && ch !== LAST && ph < AT.verify ? 'Planner' : 'Verifier'));
      }
      card.scrollTop = 0;
      render();
    }
    function inspectMemory() {
      hush();
      open = 'memory';
      const keys = Object.keys(memory.entries);
      card.append(back(), el('div', 'ts-recall', `<p class="ts-cand__goal">Experience memory: ${memory.library.length}`
        + ` entries distilled from earlier searches. ${iters.every((it) => recalledBy(it).length === keys.length)
          ? `The selector retrieved the same ${keys.length} in every iteration here.`
          : `The selector retrieved ${keys.length} of them during this search.`}</p>`
        + library(keys) + keys.map(entry).join('')));
      card.scrollTop = 0;
      render();
    }
    function closeCard() {
      if (open === null) return;
      card.querySelectorAll('video').forEach((v) => { delete v.dataset.go; v.pause(); });
      card.textContent = '';
      open = null;
    }
    Object.entries(gNode).forEach(([i, g]) => {
      g.addEventListener('click', () => inspect(i));
      g.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') showPeek(+i); });
      g.addEventListener('pointerleave', hidePeek);
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inspect(i); }
      });
    });
    memCard.tabIndex = 0;
    memCard.setAttribute('role', 'button');
    memCard.addEventListener('click', inspectMemory);
    memCard.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inspectMemory(); }
    });

    // Arrow keys: walk the tree while a node is open, step the replay otherwise.
    root.addEventListener('keydown', (e) => {
      const key = e.key.replace('Arrow', '');
      if (!['Left', 'Right', 'Up', 'Down'].includes(key) || e.target.closest('video')) return;
      if (typeof open === 'number') {
        const n = nodes[open], sibs = n.parent === null ? [open] : nodes[n.parent].kids;
        const ok = (k) => k !== undefined && k !== null && !gNode[k].classList.contains('is-off');
        const to = key === 'Up' ? n.parent : key === 'Down' ? n.kids[Math.floor(n.kids.length / 2)]
          : sibs[sibs.indexOf(open) + (key === 'Left' ? -1 : 1)];
        e.preventDefault();
        if (ok(to)) { inspect(to); gNode[to].focus({ preventScroll: true }); }
      } else if (key === 'Left' || key === 'Right') {
        e.preventDefault();
        step(key === 'Left' ? -1 : 1);
      }
    });

    /* ---------- start when seen ---------- */
    const me = { share: 0, tall: 0, auto: (on) => { if (!on) setPlaying(false); else if (!held) setPlaying(true); } };
    players.push(me);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((es, obs) => {
        if (!es.some((e) => e.isIntersecting)) return;
        near = true;
        load();
        obs.disconnect();
      }, { rootMargin: '800px 0px' }).observe(root);
      new IntersectionObserver((es) => {
        const e = es[es.length - 1];
        me.share = e.intersectionRatio;
        me.tall = e.intersectionRect.height;
        conduct();
      }, { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] }).observe(root);
    } else { near = true; load(); }
    if ('ResizeObserver' in window) new ResizeObserver(() => render()).observe(track);

    if (still) go(LAST, 0); else { groups[0].clips.forEach(fill); enter(); }
  });
})();
