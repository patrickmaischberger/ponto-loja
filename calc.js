// Contas do ponto: horas trabalhadas, hora extra, atraso, almoço, faltas.
// Não depende de tela nem de internet, por isso dá para testar sozinho.

export const pad = n => String(n).padStart(2, "0");
export const dkey = ts => { const d = new Date(ts); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
export const hhmm = ts => { const d = new Date(ts); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
export const dur = (ms, sign) => {
  const m = Math.round(Math.abs(ms) / 60000);
  const s = Math.floor(m / 60) + "h" + pad(m % 60);
  if (ms < 0 && m > 0) return "−" + s;
  return (sign && m > 0 ? "+" : "") + s;
};
export const LABELS = ["Entrada", "Saída para almoço", "Volta do almoço", "Saída"];
export const label = i => i < 4 ? LABELS[i] : (i % 2 === 0 ? "Entrada" : "Saída");
export const ST = { falta: "Falta", abono: "Abono", atestado: "Atestado", incompleto: "Registro faltando", andamento: "Em andamento", normal: "Normal" };

// Distância em metros entre dois pontos do mapa (fórmula de Haversine)
export function distanceM(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// list: registros do dia em ordem (objetos com ts em milissegundos)
export function workMs(list, running, now) {
  let s = 0; const n = list.length;
  for (let i = 0; i + 1 < n; i += 2) s += list[i + 1].ts - list[i].ts;
  if (running && n % 2 === 1) s += now - list[n - 1].ts;
  return s;
}

// Uma linha por dia do mês, com tudo calculado
export function dayRows(emp, punches, absences, month, now = Date.now()) {
  const days = {};
  punches.filter(p => p.emp === emp.id).sort((a, b) => a.ts - b.ts).forEach(p => {
    const k = dkey(p.ts); if (k.slice(0, 7) !== month) return; (days[k] = days[k] || []).push(p);
  });
  const ab = {};
  absences.forEach(a => { if (a.emp === emp.id && String(a.date).slice(0, 7) === month) ab[a.date] = a; });
  const daily = (Number(emp.daily) || 8) * 3600000, today = dkey(now);
  const tol = emp.tol != null ? Number(emp.tol) : 10, lm = emp.lunchMin != null ? Number(emp.lunchMin) : 60;
  const keys = {}; Object.keys(days).forEach(k => keys[k] = 1); Object.keys(ab).forEach(k => keys[k] = 1);
  return Object.keys(keys).sort().map(k => {
    const list = days[k] || [], a = ab[k] || null, wc = workMs(list, false, now), w = workMs(list, k === today, now), odd = list.length % 2 === 1;
    let bal = null, st = "normal";
    if (a && (a.type === "abono" || a.type === "atestado")) { st = a.type; bal = Math.max(0, wc - daily); }
    else if (a) { st = "falta"; bal = wc - daily; }
    else if (odd && k === today) st = "andamento";
    else if (odd) st = "incompleto";
    else bal = wc - daily;
    let late = 0, lunch = null, short = false;
    if (list.length && !a && /^\d\d:\d\d$/.test(emp.start || "")) {
      const dl = list[0].ts - new Date(k + "T" + emp.start + ":00").getTime();
      if (dl > tol * 60000) late = dl;
    }
    if (list.length >= 3) { lunch = list[2].ts - list[1].ts; short = lm > 0 && lunch < lm * 60000; }
    return { k, list, a, w, wc, bal, st, late, lunch, short };
  });
}

export function summary(rows) {
  const r = { total: 0, days: 0, bal: 0, inc: 0, extra: 0, owed: 0, faltas: 0, abonos: 0, atestados: 0, atrasos: 0, atrasoMs: 0, curtos: 0 };
  rows.forEach(d => {
    r.total += d.wc;
    if (d.late) { r.atrasos++; r.atrasoMs += d.late; }
    if (d.short) r.curtos++;
    if (d.st === "falta") r.faltas++; else if (d.st === "abono") r.abonos++; else if (d.st === "atestado") r.atestados++;
    else if (d.st === "incompleto") r.inc++; else if (d.st === "normal") r.days++;
    if (d.bal != null) { r.bal += d.bal; if (d.bal > 0) r.extra += d.bal; else r.owed += d.bal; }
  });
  return r;
}

export function balTxt(d) {
  if (d.bal == null) return "";
  if (Math.abs(d.bal) < 60000) return "Dentro da jornada";
  return d.bal > 0 ? "Hora extra " + dur(d.bal) : "Devendo " + dur(-d.bal);
}
export const balCls = d => d.bal == null || Math.abs(d.bal) < 60000 ? "" : (d.bal > 0 ? "pos" : "neg");
