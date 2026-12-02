/* Reads a WhatsApp chat export (.zip or .txt) and finds what people said about teachers.
 * No network, nothing stored: the planner shows the suggestions and you choose what to keep. */
(function (root) {
  "use strict";

  /** The chat text inside an export zip (WhatsApp → Export chat → Without media), or a .txt as is. */
  async function chatText(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (!(buf[0] === 0x50 && buf[1] === 0x4b)) return new TextDecoder().decode(buf);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("not a zip file");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const entries = [];
    for (let k = 0; k < count && dv.getUint32(p, true) === 0x02014b50; k++) {
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const off = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
      entries.push({ name, method, csize, off });
      p += 46 + nlen + xlen + clen;
    }
    const e = entries.find((x) => /(^|\/)_?chat\.txt$/i.test(x.name)) || entries.find((x) => /\.txt$/i.test(x.name));
    if (!e) throw new Error("no chat .txt inside the zip");
    const start = e.off + 30 + dv.getUint16(e.off + 26, true) + dv.getUint16(e.off + 28, true);
    const data = buf.subarray(start, start + e.csize);
    if (e.method === 0) return new TextDecoder().decode(data);
    if (e.method !== 8) throw new Error("unsupported zip compression");
    const out = new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")));
    return new TextDecoder().decode(await out.arrayBuffer());
  }

  const IOS = /^‎?\[(\d{1,2}\/\d{1,2}\/\d{2,4}),\s*(\d{1,2}:\d{2}(?::\d{2})?\s*[APap]\.?[Mm]\.?)\]\s*([^:]{1,60}):\s?(.*)$/;
  const ANDROID = /^‎?(\d{1,2}\/\d{1,2}\/\d{2,4}),?\s*(\d{1,2}:\d{2}(?:\s*[APap]\.?[Mm]\.?)?)\s*[-–]\s*([^:]{1,60}):\s?(.*)$/;

  /** Messages: [{ date, who, text }], multi-line messages joined. System lines are skipped. */
  function parseChat(text) {
    const msgs = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/[‎‏]/g, "");
      const m = IOS.exec(line) || ANDROID.exec(line);
      if (m) msgs.push({ date: m[1], who: m[3].trim(), text: m[4] });
      else if (msgs.length && line.trim()) msgs[msgs.length - 1].text += "\n" + line;
    }
    return msgs.filter((x) => !/^(<(media|image|sticker|video|GIF|document) omitted>|This message was deleted|null)$/i.test(x.text.trim()));
  }

  const COMMON = new Set("KUMAR RAJ DEVI PRIYA KRISHNA RAJA KANNAN SHARMA SINGH RANI MARY JOHN ANAND RAMESH SURESH DEEPA LAKSHMI SARAVANAN SUNDAR KRISHNAN PRAKASH SELVI GANESH BABU REDDY RAO SHREE SRI".split(" "));
  const words = (s) => String(s || "").toUpperCase().replace(/^(DR|PROF|MR|MRS|MS)\.?\s+/, "").split(/[^A-Z]+/).filter(Boolean);

  const SIGNS = {
    lenientUp: /\b(chill+|lenient|liberal|free (da )?marks|gives? (good |full |easy )?marks|full marks|30\s*\/\s*30|easy (grader|marking|marks)|marks? (are )?(easy|ok|good)|goa+t(ed)?|generous)\b/i,
    strict: /\b(strict|harsh|worst|bad marking|reduces? marks|mass fail|fails?|failed|trash|kharab|traumati[sz]ed|psycho|gatekeep|tough|horrible marking|v(ery)? bad)\b/i,
    avoid: /\b(avoid|don'?t (take|go for|keep|pick)|dont (take|go|keep|pick)|never (take|choose|pick)|do not take|blacklist(ed)?|beware|drop the subject)\b/i,
    high: /\b(high(er)? (class )?av(g|erage)|super high av(g|erage)|toppers?|9\s*-?\s*p(oin)?te?rs? (class|heavy)|av(g|erage) (is|was|goes|will be) (very |super |pretty )?high)\b/i,
    mid: /\b(av(g|erage) (is|was) (manageable|ok|okay|mid|normal|low|fine)|not (too )?high av(g|erage)|normal av(g|erage)|av(g|erage) ok|class av(g|erage) (is |was )?(low|mid|normal)|mid av(g|erage))\b/i,
  };

  /**
   * Teachers mentioned in the chat. teachers: [{ erp, name, codes }]. Returns [{ erp, name, codes, hits: [{ text,
   * replies: [text] }], people, lenient, avg, avoid }], most-discussed first. A teacher counts as mentioned by a
   * distinctive word of their name (4+ letters, not a common one). Words several teachers share need a second word
   * of the name in the same message, so "Prakash" alone doesn't land on five people.
   */
  function findTeachers(msgs, teachers) {
    const owners = new Map();
    for (const t of teachers) for (const w of new Set(words(t.name))) if (w.length >= 4) owners.set(w, (owners.get(w) || 0) + 1);
    const prepared = teachers.map((t) => {
      const ws = words(t.name);
      const strong = ws.filter((w) => w.length >= 4 && !COMMON.has(w));
      return { t, ws, initials: new Set(ws.filter((w) => w.length === 1)), unique: strong.filter((w) => owners.get(w) === 1), shared: strong.filter((w) => owners.get(w) > 1) };
    }).filter((x) => x.unique.length || x.shared.length);
    const re = (w) => new RegExp(`(^|[^A-Za-z])${w}([^A-Za-z]|$)`, "i");
    // "Manikandan P" when this teacher is "E Manikandan": a different person.
    const initialClash = (text, w, p) => {
      const m = new RegExp(`(?:^|[^A-Za-z])(?:([A-Za-z])\\.?\\s+)?${w}(?:\\s+([A-Za-z])\\.?)?(?=[^A-Za-z]|$)`, "i").exec(text);
      if (!m) return false;
      const near = [m[1], m[2]].filter((x) => x && x.length === 1).map((x) => x.toUpperCase());
      return near.length > 0 && p.initials.size > 0 && !near.some((x) => p.initials.has(x));
    };
    // "Dr. Shruti Mishra" / "Somnath Bera" when this teacher is "Priyanka Mishra" / "Ashis Bera": another first name
    // right next to the surname means another person (a capitalised word that isn't part of this name).
    const NOT_NAMES = new Set("DR SIR MAM MAAM MADAM PROF MR MRS MS MISS HOW IS ABOUT ABT FOR AND OR VS THE TAKE PICK GO ANY HAD HAVE WITH BY IN OF TO NO NOT YES OK THAT THIS ALSO BUT IF ANYONE GUYS BRO".split(" "));
    const otherFirstName = (text, w, p) => {
      if (p.ws.filter((x) => x.length >= 3).length < 2) return false;
      const m = new RegExp(`(?:^|[^A-Za-z])(?:([A-Z][a-z]{2,})\\.?\\s+)?${w}(?:\\s+([A-Z][a-z]{2,}))?(?=[^A-Za-z]|$)`, "i").exec(text);
      if (!m) return false;
      return [m[1], m[2]].some((x) => x && /^[A-Z]/.test(x) && !NOT_NAMES.has(x.toUpperCase()) && !p.ws.includes(x.toUpperCase()));
    };
    const matches = (text, p) => {
      for (const w of p.unique) if (re(w).test(text) && !initialClash(text, w, p) && (!otherFirstName(text, w, p) || p.ws.some((o) => o !== w && o.length >= 3 && re(o).test(text)))) return true;
      for (const w of p.shared) if (re(w).test(text) && p.ws.some((o) => o !== w && o.length >= 3 && re(o).test(text))) return true;
      return false;
    };
    const isQuestion = (t) => /\?|\b(how(['’]s| is| abt| about)|any (idea|review|reviews|suggestions?)|reviews?\b|\bvs\b|which (one|is)|should i|good\?)/i.test(t);
    const isPoll = (t) => /^poll:/i.test(t.trim());
    const found = new Map();
    msgs.forEach((m, i) => {
      if (m.text.length > 600 || isPoll(m.text)) return;
      const named = prepared.filter((p) => matches(m.text, p));
      if (!named.length || named.length >= 3) return; // a list of names asks, it doesn't tell
      for (const p of named) {
        const f = found.get(p.t.erp) || { ...p.t, hits: [], who: new Set() };
        const q = isQuestion(m.text);
        // Replies only count when the message asked about this one teacher, and only replies naming nobody else.
        const replies = q && named.length === 1
          ? msgs.slice(i + 1, i + 4).filter((r) => r.who !== m.who && r.text.length <= 220 && !isQuestion(r.text) && !prepared.some((o) => o !== p && matches(r.text, o)))
          : [];
        if (!q) f.who.add(m.who);
        replies.forEach((r) => f.who.add(r.who));
        f.hits.push({ text: m.text.trim(), question: q, replies: replies.map((r) => r.text.trim()), date: m.date });
        found.set(p.t.erp, f);
      }
    });
    return [...found.values()].map((f) => {
      // What people said: statements that name them, and answers to questions about them.
      const said = f.hits.flatMap((h) => (h.question ? h.replies : [h.text, ...h.replies])).join("\n");
      const up = SIGNS.lenientUp.test(said), down = SIGNS.strict.test(said);
      const opinion = !!said.trim() && (up || down || SIGNS.high.test(said) || SIGNS.mid.test(said) || SIGNS.avoid.test(said) || /\b(good|bad|great|best|recommend|teach(es)? well|nice|okay|decent|goat)\b/i.test(said));
      return {
        erp: f.erp, name: f.name, codes: f.codes, hits: f.hits, people: f.who.size,
        lenient: up && !down ? 1 : down && !up ? -1 : 0,
        avg: SIGNS.high.test(said) ? "high" : SIGNS.mid.test(said) ? "mid" : null,
        avoid: SIGNS.avoid.test(said),
        opinion,
      };
    }).sort((a, b) => b.opinion - a.opinion || b.people - a.people || b.hits.length - a.hits.length);
  }

  root.FFCS_WHATSAPP = { chatText, parseChat, findTeachers, SIGNS };
})(typeof globalThis !== "undefined" ? globalThis : this);
