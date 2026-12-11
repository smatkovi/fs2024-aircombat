// aircombat toolbar panel: settings, start/stop and the status of the fight.
// Talks to the aircombat program over a WebSocket on localhost; the program
// does the fighting.  Runs in the sim's UI (Coherent GT) and, for testing,
// in a normal browser (tools/panel-preview.html).

(function () {
  'use strict';

  var PORT = 51780;
  var SKILLS = ['rookie', 'veteran', 'ace'];

  // One connection for the whole UI view, shared by every panel instance.
  var link = {
    ws: null,
    info: null,
    state: null,
    error: '',
    views: [],
    retry: null,

    connect: function () {
      var self = this;
      if (this.ws) return;
      var ws;
      try { ws = new WebSocket('ws://127.0.0.1:' + PORT); } catch (e) { this.later(); return; }
      this.ws = ws;
      ws.onopen = function () { self.error = ''; self.send({ type: 'hello' }); self.update(); };
      ws.onmessage = function (ev) {
        var m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.type === 'info') self.info = m;
        else if (m.type === 'state') self.state = m;
        else if (m.type === 'error') self.error = m.text;
        self.update();
      };
      ws.onclose = function () { self.ws = null; self.state = null; self.update(); self.later(); };
      ws.onerror = function () { /* onclose follows */ };
    },
    later: function () {
      var self = this;
      if (this.retry) return;
      this.retry = setTimeout(function () { self.retry = null; self.connect(); }, 3000);
    },
    send: function (m) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); },
    open: function () { return !!(this.ws && this.ws.readyState === 1); },
    update: function () { for (var i = 0; i < this.views.length; i++) this.views[i].render(); },
  };

  var Base = window.TemplateElement || HTMLElement;

  class AircombatPanel extends Base {
    get templateID() { return 'AIRCOMBAT_PANEL_TEMPLATE'; }

    connectedCallback() {
      if (super.connectedCallback) super.connectedCallback();
      // outside the sim (or if the base did not stamp the template): do it here
      if (!this.querySelector('.ac')) {
        var t = document.getElementById(this.templateID);
        if (t) this.innerHTML = t.innerHTML;
      }
      this.root = this.querySelector('.ac');
      if (!this.root) return;
      this.lodWant = null;
      this.bind();
      if (link.views.indexOf(this) < 0) link.views.push(this);
      link.connect();
      this.render();
    }

    disconnectedCallback() {
      var i = link.views.indexOf(this);
      if (i >= 0) link.views.splice(i, 1);
      this.stopHold();
    }

    q(sel) { return this.root.querySelector(sel); }

    bind() {
      var self = this;
      var buttons = this.root.querySelectorAll('[data-a]');
      for (var i = 0; i < buttons.length; i++) {
        (function (b) {
          var act = b.getAttribute('data-a');
          b.addEventListener('mousedown', function (e) {
            e.preventDefault();
            self.act(act);
            // hold +/- to repeat, faster after a while
            if (b.getAttribute('data-hold')) {
              var n = 0;
              self.stopHold();
              self.hold = setTimeout(function rep() {
                self.act(act);
                n++;
                self.hold = setTimeout(rep, n > 8 ? 50 : 120);
              }, 400);
            }
          });
        })(buttons[i]);
      }
      this.onUp = function () { self.stopHold(); };
      window.addEventListener('mouseup', this.onUp);
    }

    stopHold() { if (this.hold) { clearTimeout(this.hold); this.hold = null; } }

    settings() { return (link.info && link.info.settings) || {}; }

    set(patch) {
      // optimistic: show it at once, the server confirms with a new info
      if (link.info) for (var k in patch) link.info.settings[k] = patch[k];
      link.send({ type: 'set', settings: patch });
      this.render();
    }

    scenarios(era) {
      var all = (link.info && link.info.scenarios) || [];
      return era ? all.filter(function (s) { return s.era === era; }) : all;
    }

    act(a) {
      var s = this.settings(), max = (link.info && link.info.maxPerSide) || 40;
      var cur = this.scenarios().filter(function (x) { return x.id === s.scenario; })[0];
      switch (a) {
        case 'era-ww2': case 'era-jet': {
          var era = a.slice(4);
          if (cur && cur.era === era) return;
          var first = this.scenarios(era)[0];
          if (first) this.set({ scenario: first.id });
          return;
        }
        case 'scn-prev': case 'scn-next': {
          var list = this.scenarios(cur ? cur.era : null);
          var i = 0;
          for (var j = 0; j < list.length; j++) if (list[j].id === s.scenario) i = j;
          i = (i + (a === 'scn-next' ? 1 : list.length - 1)) % list.length;
          if (list[i]) this.set({ scenario: list[i].id });
          return;
        }
        case 'side-': return this.set({ side: Math.max(1, (s.side || 1) - 1) });
        case 'side+': return this.set({ side: Math.min(max, (s.side || 1) + 1) });
        case 'enemies-': return this.set({ enemies: Math.max(1, (s.enemies || 1) - 1) });
        case 'enemies+': return this.set({ enemies: Math.min(max, (s.enemies || 1) + 1) });
        case 'skill': return this.set({ skill: SKILLS[(SKILLS.indexOf(s.skill) + 1) % SKILLS.length] });
        case 't-traffic': return this.set({ traffic: !s.traffic });
        case 't-dots': return this.set({ dots: !s.dots });
        case 't-effects': return this.set({ effects: !s.effects });
        case 't-god': return this.set({ god: !s.god });
        case 'start': link.error = ''; link.send({ type: 'start' }); return;
        case 'stop': link.send({ type: 'stop' }); return;
        case 'lod-': case 'lod+': {
          var v = this.lodShown();
          v = Math.round((v + (a === 'lod+' ? 0.5 : -0.5)) * 2) / 2;
          this.lodWant = Math.max(1, Math.min(10, v));
          this.render();
          return;
        }
        case 'lod-set':
          if (this.lodWant != null) link.send({ type: 'lod', desktop: this.lodWant });
          return;
        default:
      }
    }

    lodShown() {
      if (this.lodWant != null) return this.lodWant;
      var l = link.info && link.info.lod;
      if (l && l.pending && l.pending.desktop != null) return l.pending.desktop;
      if (l && l.current && l.current.desktop != null) return l.current.desktop;
      return 2;
    }

    text(sel, t) { var e = this.q(sel); if (e && e.textContent !== t) e.textContent = t; }
    flag(el, cls, on) { if (el) { if (on) el.classList.add(cls); else el.classList.remove(cls); } }

    render() {
      if (!this.root) return;
      var info = link.info, st = link.state || {}, s = this.settings();
      var up = link.open(), sim = up && st.connected;

      // connection line
      this.flag(this.root, 'ac-offline', !up);
      this.flag(this.root, 'ac-nosim', up && !st.connected);
      this.text('.ac-conn-text', !up ? 'aircombat is not running'
        : !st.connected ? 'aircombat: waiting for the sim'
          : 'aircombat' + (info && info.aircraft ? ' · ' + info.aircraft : ''));
      this.text('.ac-help', !up ? 'Start the aircombat program on this PC (it connects by itself).' : link.error || '');

      // scenario
      var cur = this.scenarios().filter(function (x) { return x.id === s.scenario; })[0];
      this.text('.ac-scn-title', cur ? cur.title : '—');
      this.text('.ac-scn-text', cur ? cur.text : '');
      var tabs = this.root.querySelectorAll('.ac-tab');
      for (var i = 0; i < tabs.length; i++) this.flag(tabs[i], 'ac-on', cur && tabs[i].getAttribute('data-a') === 'era-' + cur.era);

      // counts and options
      this.text('[data-v="side"]', s.side != null ? String(s.side) : '-');
      this.text('[data-v="enemies"]', s.enemies != null ? String(s.enemies) : '-');
      this.text('[data-v="skill"]', s.skill || '-');
      var tg = { 't-traffic': s.traffic, 't-dots': s.dots, 't-effects': s.effects, 't-god': s.god };
      for (var k in tg) this.flag(this.q('[data-a="' + k + '"]'), 'ac-on', !!tg[k]);

      // start / stop
      var running = st.phase && st.phase !== 'idle';
      this.flag(this.q('.ac-start'), 'ac-disabled', !sim);
      this.flag(this.q('.ac-stop'), 'ac-disabled', !sim || !running);

      // status
      this.text('.ac-msg', st.msg || (sim ? 'Ready. Fly, then press START.' : ''));
      this.text('.ac-warn', st.warn || '');
      this.text('.ac-hit', st.hit || '');
      this.bar('hp', st.hp, st.hp != null ? Math.round(st.hp * 100) + ' %' : '');
      this.bar('ammo', st.ammoMax ? st.ammo / st.ammoMax : null, st.ammoMax ? String(st.ammo) : '');
      var facts = [];
      if (st.missiles != null) facts.push('MSL ' + st.missiles);
      if (st.flares != null) facts.push('FLR ' + st.flares);
      if (st.wing) facts.push('WING ' + st.wing);
      if (st.bandits) facts.push('BANDITS ' + st.bandits);
      if (st.kills != null) facts.push('KILLS ' + st.kills);
      this.text('.ac-facts', facts.join('   '));
      this.text('.ac-target', st.target || '');
      this.flag(this.q('.ac-status'), 'ac-hidden', !sim);

      // view distance
      var l = info && info.lod;
      this.text('[data-v="lod"]', this.lodShown().toFixed(1));
      var note;
      if (!l || !l.current) note = 'Object level of detail: unknown (UserCfg.opt not found).';
      else if (l.pending) note = 'Now ' + l.current.desktop + '. Set to ' + l.pending.desktop + ' when the sim closes: restart the sim to use it.';
      else note = 'Object level of detail, now ' + l.current.desktop + ' (the sim menu stops at 2). Higher = aircraft drawn farther, lower frame rate.';
      this.text('[data-v="lod-note"]', note);
    }

    bar(name, frac, label) {
      var f = this.q('[data-bar="' + name + '"]');
      if (f) {
        var w = frac == null ? 0 : Math.max(0, Math.min(1, frac));
        f.style.width = (w * 100).toFixed(1) + '%';
        this.flag(f, 'ac-low', frac != null && w < 0.3);
      }
      this.text('[data-n="' + name + '"]', label || '');
    }
  }

  if (!window.customElements.get('aircombat-panel')) window.customElements.define('aircombat-panel', AircombatPanel);
  link.connect();
  window.aircombatLink = link; // for the preview page
  if (typeof checkAutoload === 'function') checkAutoload();
})();
