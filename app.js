import { firebaseConfig, adminEmail } from "./config.js";
import * as C from "./calc.js";

const FB = "https://www.gstatic.com/firebasejs/10.12.2/";
const FACE_LIMIT = 0.5;      // quanto menor, mais rígido o reconhecimento do rosto (0.6 é o padrão da biblioteca)
const MIN_PUNCH_GAP = 60000; // evita bater duas vezes sem querer (1 minuto)

const $ = s => document.querySelector(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PROPS = ["value", "checked", "disabled", "hidden", "type", "min", "max", "step", "placeholder", "required", "maxLength", "selected"];
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  if (props) for (const k in props) {
    const v = props[k];
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e[k] = v;
    else if (PROPS.includes(k)) e[k] = v;
    else e.setAttribute(k, v);
  }
  kids.flat(2).forEach(c => { if (c == null || c === false) return; e.append(c.nodeType ? c : document.createTextNode(String(c))); });
  return e;
}
let toastT;
function toast(m) { const t = $("#toast"); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 3800); }
const SCREENS = ["Loading", "Setup", "Error", "Pick", "Wait", "Enroll", "Home", "Login", "Admin"];
function show(n, msg) { SCREENS.forEach(s => $("#screen" + s).hidden = s !== n); if (msg) $("#loadingTxt").textContent = msg; window.scrollTo(0, 0); }
function friendly(e) {
  const c = (e && e.code) || "", m = (e && e.message) || "";
  if (c.includes("permission-denied")) return "O Firebase recusou o acesso. Confira se as regras foram publicadas e se o e-mail do dono está certo nas regras e no config.js.";
  if (c.includes("unavailable") || c.includes("network")) return "Sem internet. Confira a conexão e tente de novo.";
  if (c.includes("operation-not-allowed")) return "Falta ativar o login 'Anônimo' (e 'E-mail/senha') no Firebase, em Authentication.";
  if (c.includes("unauthorized-domain")) return "Falta adicionar o endereço deste site em 'Domínios autorizados', no Authentication do Firebase.";
  if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found") || c.includes("invalid-email")) return "E-mail ou senha incorretos.";
  if (c.includes("too-many-requests")) return "Muitas tentativas. Espere alguns minutos.";
  return m || "Erro desconhecido.";
}
function fail(e) { console.error(e); $("#errTxt").textContent = friendly(e); show("Error"); }
const byName = (a, b) => String(a.name).localeCompare(String(b.name), "pt-BR");

let db, auth, A, F;       // banco, login, funções do login e do banco
const S = { uid: "", emp: null, claim: null, face: null, today: [], busy: false, lastDay: C.dkey(Date.now()), a: null };

/* ------------------------------------------------------------------ */
/*  Rosto                                                              */
/* ------------------------------------------------------------------ */
const faceKey = id => "ponto.face." + id;
function loadFace(id) { try { const v = localStorage.getItem(faceKey(id)); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function saveFace(id, arr) { try { localStorage.setItem(faceKey(id), JSON.stringify(arr)); } catch (e) { throw new Error("Não consegui guardar o rosto neste celular. Saia da aba anônima e tente de novo."); } }

let modelsReady = false;
async function loadModels() {
  if (modelsReady) return;
  if (typeof faceapi === "undefined") throw new Error("A leitura de rosto não carregou. Atualize a página.");
  await faceapi.nets.tinyFaceDetector.loadFromUri(".");
  await faceapi.nets.faceLandmark68Net.loadFromUri(".");
  await faceapi.nets.faceRecognitionNet.loadFromUri(".");
  modelsReady = true;
}

// mode "enroll": devolve o código do rosto (média de 5 leituras)
// mode "verify": devolve {ok, d} comparando com o código guardado
async function runCamera(mode, template) {
  const modal = $("#cam"), video = $("#camVideo"), status = $("#camStatus");
  status.textContent = "Carregando a leitura de rosto… (na primeira vez demora um pouco)";
  modal.hidden = false;
  let stream, cancelled = false;
  $("#camCancel").onclick = () => { cancelled = true; };
  try {
    await loadModels();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
    } catch (e) {
      throw new Error("Não consegui abrir a câmera. Permita o uso da câmera nas configurações do navegador e tente de novo.");
    }
    video.srcObject = stream; await video.play();
    const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
    const t0 = Date.now(), samples = []; let good = 0, bad = 0, best = 9;
    while (!cancelled && Date.now() - t0 < 30000) {
      const r = await faceapi.detectSingleFace(video, opts).withFaceLandmarks().withFaceDescriptor();
      if (!r || r.detection.score < 0.6) { status.textContent = "Não achei o seu rosto. Olhe para a câmera, com boa luz."; await sleep(250); continue; }
      if (mode === "enroll") {
        samples.push(Array.from(r.descriptor));
        status.textContent = "Fique parado… " + samples.length + " de 5";
        if (samples.length >= 5) {
          const mean = samples[0].map((_, i) => samples.reduce((s, x) => s + x[i], 0) / samples.length);
          const spread = Math.max(...samples.map(x => faceapi.euclideanDistance(x, mean)));
          if (spread > 0.4) throw new Error("O rosto mexeu muito durante a leitura. Tente de novo, parado e com boa luz.");
          return mean;
        }
        await sleep(450);
      } else {
        const d = faceapi.euclideanDistance(r.descriptor, template);
        best = Math.min(best, d);
        if (d <= FACE_LIMIT) { good++; status.textContent = "Reconhecendo…"; if (good >= 2) return { ok: true, d }; }
        else { good = 0; bad++; status.textContent = "Não reconheci. Olhe de frente para a câmera."; if (bad >= 10) return { ok: false, d: best }; }
        await sleep(300);
      }
    }
    if (cancelled) return null;
    throw new Error("Não consegui ler o seu rosto a tempo. Tente de novo com mais luz.");
  } finally {
    if (stream) stream.getTracks().forEach(t => t.stop());
    video.srcObject = null; modal.hidden = true;
  }
}

/* ------------------------------------------------------------------ */
/*  Localização                                                        */
/* ------------------------------------------------------------------ */
function getPosition() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error("Este celular não oferece localização."));
    navigator.geolocation.getCurrentPosition(res, e => {
      rej(new Error(e.code === 1 ? "A localização está bloqueada. Permita o uso da localização nas configurações do navegador e tente de novo."
        : e.code === 3 ? "Não consegui achar sua localização a tempo. Vá para um lugar mais aberto e tente de novo."
        : "Não consegui descobrir onde você está."));
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
}

/* ------------------------------------------------------------------ */
/*  Funcionário                                                        */
/* ------------------------------------------------------------------ */
async function startEmployee(user) {
  S.uid = user.uid; show("Loading", "Carregando…");
  const cl = await F.getDoc(F.doc(db, "claims", S.uid));
  if (!cl.exists()) return showPick();
  S.claim = cl.data();
  if (S.claim.status !== "approved") { $("#waitTxt").textContent = "Você pediu liberação como " + (S.claim.empName || "funcionário") + ". Avise o dono. Quando ele aprovar, toque em Atualizar."; return show("Wait"); }
  const ed = await F.getDoc(F.doc(db, "employees", S.claim.emp));
  S.emp = ed.exists() ? { id: ed.id, ...ed.data() } : null;
  if (!S.emp || S.emp.uid !== S.uid || S.emp.active === false) {
    $("#waitTxt").textContent = "Este celular não está mais liberado. Fale com o dono.";
    return show("Wait");
  }
  S.face = loadFace(S.emp.id);
  if (!S.face) {
    if (S.claim.enrollOk) return show("Enroll");
    $("#waitTxt").textContent = "O rosto deste celular não está cadastrado. Peça ao dono para liberar um novo cadastro de rosto e toque em Atualizar.";
    return show("Wait");
  }
  await showHome();
}

async function showPick() {
  const snap = await F.getDocs(F.collection(db, "employees"));
  const free = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(e => e.active !== false && !e.uid).sort(byName);
  $("#pickList").replaceChildren(...free.map(e => h("button", { class: "btn sec", onclick: () => claimName(e) }, e.name)));
  $("#pickEmpty").hidden = free.length > 0;
  show("Pick");
}
async function claimName(e) {
  if (!confirm("Você é " + e.name + "?")) return;
  try {
    await F.setDoc(F.doc(db, "claims", S.uid), { emp: e.id, empName: e.name, status: "pending", enrollOk: false, device: navigator.userAgent.slice(0, 90), created: F.serverTimestamp() });
    await startEmployee({ uid: S.uid });
  } catch (err) { toast(friendly(err)); }
}

async function enroll() {
  try {
    const mean = await runCamera("enroll");
    if (!mean) return;
    saveFace(S.emp.id, mean);
    await F.updateDoc(F.doc(db, "claims", S.uid), { enrollOk: false });
    S.face = mean; toast("Rosto cadastrado ✔");
    await showHome();
  } catch (e) { toast(friendly(e)); }
}

async function showHome() {
  $("#hello").textContent = "Olá, " + String(S.emp.name).split(" ")[0];
  show("Home"); $("#punchMsg").textContent = "";
  await refreshToday();
}
async function refreshToday() {
  const day = C.dkey(Date.now());
  const snap = await F.getDocs(F.query(F.collection(db, "punches"), F.where("uid", "==", S.uid), F.where("day", "==", day)));
  S.today = snap.docs.map(d => ({ id: d.id, ts: d.data().ts ? d.data().ts.toMillis() : Date.now() })).sort((a, b) => a.ts - b.ts);
  renderToday();
}
function renderToday() {
  const list = $("#todayList"); list.replaceChildren(...S.today.map((p, i) => h("li", null, h("span", null, C.label(i)), h("b", null, C.hhmm(p.ts)))));
  $("#todayEmpty").hidden = S.today.length > 0;
  $("#punchBtn").textContent = "Bater ponto: " + C.label(S.today.length);
  $("#punchBtn").disabled = S.busy;
  $("#worked").textContent = C.dur(C.workMs(S.today, true, Date.now()));
}

async function punch() {
  if (S.busy) return;
  const msg = $("#punchMsg"); S.busy = true; renderToday();
  try {
    const last = S.today[S.today.length - 1];
    if (last && Date.now() - last.ts < MIN_PUNCH_GAP) throw new Error("Você já bateu o ponto agora há pouco. Espere 1 minuto.");
    msg.textContent = "Conferindo onde você está…";
    const st = await F.getDoc(F.doc(db, "config", "store"));
    if (!st.exists()) throw new Error("O dono ainda não marcou onde fica a loja. Avise o dono.");
    const store = st.data(), pos = await getPosition();
    const dist = C.distanceM(pos.coords.latitude, pos.coords.longitude, store.lat, store.lng), acc = pos.coords.accuracy || 0;
    if (acc > Math.max(150, store.radius)) throw new Error("O sinal de localização está fraco (erro de " + Math.round(acc) + " m). Vá para um lugar mais aberto e tente de novo.");
    if (dist > store.radius) throw new Error("Você está a cerca de " + Math.round(dist) + " m da loja. O ponto só pode ser batido a até " + store.radius + " m.");
    msg.textContent = "Agora o rosto…";
    const r = await runCamera("verify", S.face);
    if (!r) { msg.textContent = ""; return; }
    if (!r.ok) throw new Error("Não reconheci o seu rosto. Tente de novo, de frente para a câmera e com boa luz.");
    msg.textContent = "Salvando…";
    await F.addDoc(F.collection(db, "punches"), {
      emp: S.emp.id, uid: S.uid, ts: F.serverTimestamp(), day: C.dkey(Date.now()),
      lat: pos.coords.latitude, lng: pos.coords.longitude, dist: Math.round(dist), acc: Math.round(acc), face: +r.d.toFixed(3)
    });
    await refreshToday();
    msg.textContent = ""; toast("Ponto registrado às " + C.hhmm(S.today.length ? S.today[S.today.length - 1].ts : Date.now()) + " ✔");
  } catch (e) { msg.textContent = ""; toast(friendly(e)); }
  finally { S.busy = false; renderToday(); }
}

/* ------------------------------------------------------------------ */
/*  Dono                                                               */
/* ------------------------------------------------------------------ */
const monthItems = () => {
  const out = [], d = new Date(); d.setDate(1);
  for (let i = 0; i < 12; i++) {
    const t = d.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
    out.push({ v: d.getFullYear() + "-" + C.pad(d.getMonth() + 1), t: t.charAt(0).toUpperCase() + t.slice(1) });
    d.setMonth(d.getMonth() - 1);
  }
  return out;
};
const monthName = m => { const p = m.split("-"); return new Date(+p[0], +p[1] - 1, 1).toLocaleDateString("pt-BR", { month: "long", year: "numeric" }); };
const dayLabel = k => new Date(k + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
const activeEmps = () => S.a.emps.filter(e => e.active !== false).sort(byName);
function select(items, value, onchange) { const s = h("select", { onchange: ev => onchange(ev.target.value) }, items.map(i => h("option", { value: i.v }, i.t))); s.value = value; return s; }

async function startAdmin() {
  show("Loading", "Carregando o painel…");
  S.a = { month: C.dkey(Date.now()).slice(0, 7), sel: "", tab: "Team", emps: [], claims: [], store: null, punches: [], abs: [] };
  await loadAdmin();
  show("Admin"); showTab("Team");
}
async function loadAdmin() {
  const [e, c, st] = await Promise.all([F.getDocs(F.collection(db, "employees")), F.getDocs(F.collection(db, "claims")), F.getDoc(F.doc(db, "config", "store"))]);
  S.a.emps = e.docs.map(d => ({ id: d.id, ...d.data() }));
  S.a.claims = c.docs.map(d => ({ id: d.id, ...d.data() }));
  S.a.store = st.exists() ? st.data() : null;
  await loadMonth();
}
async function loadMonth() {
  const [y, m] = S.a.month.split("-").map(Number);
  const a = F.Timestamp.fromDate(new Date(y, m - 1, 1)), b = F.Timestamp.fromDate(new Date(y, m, 1));
  const [p, ab] = await Promise.all([
    F.getDocs(F.query(F.collection(db, "punches"), F.where("ts", ">=", a), F.where("ts", "<", b))),
    F.getDocs(F.query(F.collection(db, "absences"), F.where("month", "==", S.a.month)))
  ]);
  S.a.punches = p.docs.map(d => { const x = d.data(); return { id: d.id, ...x, ts: x.ts.toMillis() }; });
  S.a.abs = ab.docs.map(d => ({ id: d.id, ...d.data() }));
}
async function refreshAdmin() { await loadAdmin(); showTab(S.a.tab); }
async function changeMonth(v) { S.a.month = v; try { await loadMonth(); showTab(S.a.tab); } catch (e) { toast(friendly(e)); } }
function showTab(t) {
  S.a.tab = t;
  ["Team", "Month", "Days", "Store"].forEach(k => $("#tab" + k).hidden = k !== t);
  document.querySelectorAll("#screenAdmin .nav button").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === t)));
  ({ Team: renderTeam, Month: renderMonth, Days: renderDays, Store: renderStore })[t]();
}
async function act(fn, okMsg) { try { await fn(); if (okMsg) toast(okMsg); } catch (e) { toast(friendly(e)); } }

/* ---- Equipe ---- */
function renderTeam() {
  const root = $("#tabTeam"), kids = [];
  const pend = S.a.claims.filter(c => c.status === "pending");
  if (pend.length) kids.push(h("div", { class: "card" }, h("h2", null, "Pedidos de liberação (" + pend.length + ")"),
    pend.map(c => h("div", { class: "emp" }, h("div", { class: "nm" }, c.empName || "?"), h("p", { class: "hint" }, "Aparelho: " + (c.device || "")),
      h("div", { class: "acts" }, h("button", { class: "btn small", onclick: () => approve(c) }, "Aprovar"), h("button", { class: "btn danger small", onclick: () => refuse(c) }, "Recusar")))),
    h("p", { class: "hint" }, "Só aprove depois de confirmar pessoalmente que o pedido é daquela pessoa.")));

  const f = h("form", { onsubmit: addEmployee },
    h("label", { class: "l" }, "Nome"), h("input", { type: "text", name: "name", maxLength: 60, required: true, placeholder: "Ex.: Maria Silva" }),
    h("div", { class: "row2", style: "margin-top:10px" },
      h("div", null, h("label", { class: "l" }, "Horas por dia"), h("input", { type: "number", name: "daily", value: "8", min: "1", max: "16", step: "any" })),
      h("div", null, h("label", { class: "l" }, "Entrada (opcional)"), h("input", { type: "time", name: "start" }))),
    h("div", { class: "row2", style: "margin-top:10px" },
      h("div", null, h("label", { class: "l" }, "Tolerância (min)"), h("input", { type: "number", name: "tol", value: "10", min: "0", max: "120" })),
      h("div", null, h("label", { class: "l" }, "Almoço mínimo (min)"), h("input", { type: "number", name: "lunch", value: "60", min: "0", max: "240" }))),
    h("button", { class: "btn", type: "submit", style: "width:100%;margin-top:12px" }, "Cadastrar"));
  kids.push(h("div", { class: "card" }, h("h2", null, "Cadastrar pessoa"), f));

  const emps = S.a.emps.slice().sort((a, b) => (a.active === false) - (b.active === false) || byName(a, b));
  kids.push(h("div", { class: "card" }, h("h2", null, "Equipe"), emps.length ? emps.map(empRow) : h("p", { class: "hint" }, "Ninguém cadastrado ainda.")));
  root.replaceChildren(...kids);
}
function empRow(e) {
  const off = e.active === false;
  const field = (lbl, type, val, key, parse) => {
    const i = h("input", { type, value: String(val) }); if (type === "number") i.step = "any";
    i.onchange = () => {
      const v = parse(i.value); if (v === null) { toast("Valor inválido."); i.value = String(val); return; }
      act(async () => { await F.updateDoc(F.doc(db, "employees", e.id), { [key]: v }); e[key] = v; val = v; }, "Salvo ✔");
    };
    return h("div", null, h("label", null, lbl), i);
  };
  const num = (a, z) => v => { const n = parseFloat(String(v).replace(",", ".")); return n >= a && n <= z ? n : null; };
  const hasFace = !!e.uid;
  return h("div", { class: "emp" },
    h("div", { class: "head" }, h("div", { class: "nm" + (off ? " off" : "") }, e.name, off ? h("span", { class: "badge" }, "desativado") : null, hasFace ? h("span", { class: "badge" }, "celular liberado") : null)),
    h("div", { class: "cfg" },
      field("Horas por dia", "number", Number(e.daily) || 8, "daily", num(1, 16)),
      field("Entrada", "time", e.start || "", "start", v => v === "" || /^\d\d:\d\d$/.test(v) ? v : null),
      field("Tolerância (min)", "number", e.tol != null ? e.tol : 10, "tol", num(0, 120)),
      field("Almoço mínimo (min)", "number", e.lunchMin != null ? e.lunchMin : 60, "lunchMin", num(0, 240))),
    h("div", { class: "acts" },
      h("button", { class: "btn sec small", onclick: () => act(async () => { await F.updateDoc(F.doc(db, "employees", e.id), { active: off }); await refreshAdmin(); }, off ? "Reativado ✔" : "Desativado. Os registros ficam guardados.") }, off ? "Reativar" : "Desativar"),
      hasFace ? h("button", { class: "btn sec small", onclick: () => act(async () => { await F.updateDoc(F.doc(db, "claims", e.uid), { enrollOk: true }); }, "Liberado. O funcionário já pode cadastrar o rosto de novo.") }, "Liberar novo rosto") : null,
      hasFace ? h("button", { class: "btn danger small", onclick: () => unlink(e) }, "Desvincular celular") : null));
}
async function addEmployee(ev) {
  ev.preventDefault(); const f = ev.target.elements;
  const name = f.name.value.trim().replace(/\s+/g, " "), daily = parseFloat(String(f.daily.value).replace(",", ".")), tol = parseInt(f.tol.value, 10), lunch = parseInt(f.lunch.value, 10);
  if (!name) return toast("Digite o nome.");
  if (!(daily >= 1 && daily <= 16)) return toast("A jornada deve ser entre 1 e 16 horas.");
  if (!(tol >= 0 && tol <= 120) || !(lunch >= 0 && lunch <= 240)) return toast("Confira a tolerância e o almoço.");
  if (S.a.emps.some(e => e.active !== false && e.name.toLowerCase() === name.toLowerCase())) return toast("Já existe alguém com esse nome.");
  await act(async () => {
    await F.addDoc(F.collection(db, "employees"), { name, daily, start: f.start.value || "", tol, lunchMin: lunch, active: true, uid: "", created: F.serverTimestamp() });
    await refreshAdmin();
  }, "Cadastrado ✔");
}
async function approve(c) {
  const e = S.a.emps.find(x => x.id === c.emp);
  if (!e) return toast("Esse funcionário não existe mais.");
  if (e.uid && !confirm(e.name + " já tem outro celular liberado. Trocar para este?")) return;
  await act(async () => {
    const b = F.writeBatch(db);
    if (e.uid && e.uid !== c.id) b.delete(F.doc(db, "claims", e.uid));
    b.update(F.doc(db, "employees", e.id), { uid: c.id });
    b.update(F.doc(db, "claims", c.id), { status: "approved", enrollOk: true });
    await b.commit(); await refreshAdmin();
  }, "Aprovado ✔ Agora o funcionário cadastra o rosto.");
}
async function refuse(c) { if (!confirm("Recusar o pedido de " + (c.empName || "?") + "?")) return; await act(async () => { await F.deleteDoc(F.doc(db, "claims", c.id)); await refreshAdmin(); }, "Pedido recusado."); }
async function unlink(e) {
  if (!confirm("Desvincular o celular de " + e.name + "? Ele precisará pedir liberação de novo.")) return;
  await act(async () => { const b = F.writeBatch(db); b.update(F.doc(db, "employees", e.id), { uid: "" }); b.delete(F.doc(db, "claims", e.uid)); await b.commit(); await refreshAdmin(); }, "Celular desvinculado.");
}

/* ---- Mês ---- */
function download(name, rows) {
  const csv = "\ufeff" + rows.map(r => r.map(v => { v = String(v); return /[;"\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(";")).join("\r\n");
  const a = h("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })), download: name });
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const rowsOf = e => C.dayRows(e, S.a.punches, S.a.abs, S.a.month);
function renderMonth() {
  const root = $("#tabMonth"), act_ = activeEmps();
  const body = act_.map(e => {
    const r = C.summary(rowsOf(e)), sub = [];
    if (r.faltas) sub.push(r.faltas + (r.faltas > 1 ? " faltas" : " falta"));
    if (r.atestados) sub.push(r.atestados + (r.atestados > 1 ? " atestados" : " atestado"));
    if (r.abonos) sub.push(r.abonos + (r.abonos > 1 ? " abonos" : " abono"));
    if (r.atrasos) sub.push(r.atrasos + (r.atrasos > 1 ? " atrasos" : " atraso"));
    if (r.curtos) sub.push(r.curtos + (r.curtos > 1 ? " almoços curtos" : " almoço curto"));
    if (r.inc) sub.push(r.inc + (r.inc > 1 ? " dias incompletos" : " dia incompleto"));
    return h("tr", { class: "go", onclick: () => { S.a.sel = e.id; showTab("Days"); } },
      h("td", null, h("div", null, e.name), sub.length ? h("div", { class: "flag" }, sub.join(" · ")) : null),
      h("td", null, C.dur(r.total)), h("td", { class: r.extra >= 60000 ? "pos" : "" }, C.dur(r.extra)),
      h("td", { class: r.bal >= 60000 ? "pos" : r.bal <= -60000 ? "neg" : "" }, C.dur(r.bal, true)));
  });
  root.replaceChildren(
    h("div", { class: "card" }, h("label", { class: "l" }, "Mês"), select(monthItems(), S.a.month, changeMonth)),
    h("div", { class: "card" }, h("h2", null, "Resumo por pessoa"),
      h("table", null, h("thead", null, h("tr", null, h("th", null, "Nome"), h("th", null, "Horas"), h("th", null, "Extras"), h("th", null, "Saldo"))), h("tbody", null, body)),
      act_.length ? null : h("p", { class: "hint" }, "Ninguém cadastrado ainda."),
      h("p", { class: "hint" }, "Extras = horas acima da jornada em cada dia. Saldo = extras menos as horas que faltaram (inclui faltas). Dias com registro faltando ficam fora da conta. Toque em uma pessoa para ver o dia a dia.")),
    h("div", { class: "card" }, h("h2", null, "Baixar planilha (abre no Excel)"),
      h("div", { class: "row2" },
        h("button", { class: "btn sec", onclick: exportSummary }, "Resumo do mês"),
        h("button", { class: "btn sec", onclick: exportDetail }, "Dia a dia"))));
}
function exportSummary() {
  const rows = [["Funcionário", "Mês", "Dias normais", "Horas trabalhadas", "Jornada diária (h)", "Horas extras", "Horas devendo", "Saldo", "Faltas", "Atestados", "Abonos", "Dias incompletos", "Atrasos", "Tempo de atraso", "Almoços curtos"]];
  activeEmps().forEach(e => { const r = C.summary(rowsOf(e)); rows.push([e.name, monthName(S.a.month), r.days, C.dur(r.total), Number(e.daily) || 8, C.dur(r.extra), C.dur(-r.owed), C.dur(r.bal, true), r.faltas, r.atestados, r.abonos, r.inc, r.atrasos, C.dur(r.atrasoMs), r.curtos]); });
  download("ponto-" + S.a.month + "-resumo.csv", rows);
}
function exportDetail() {
  const rows = [["Funcionário", "Data", "Entrada", "Saída almoço", "Volta almoço", "Saída", "Outros registros", "Total do dia", "Extra ou saldo do dia", "Almoço", "Atraso", "Situação", "Observação"]];
  activeEmps().forEach(e => rowsOf(e).forEach(d => {
    const t = d.list.map(p => C.hhmm(p.ts));
    rows.push([e.name, new Date(d.k + "T12:00:00").toLocaleDateString("pt-BR"), t[0] || "", t[1] || "", t[2] || "", t[3] || "", t.slice(4).join(" "),
      d.list.length ? C.dur(d.wc) : "", d.bal == null ? "" : C.dur(d.bal, true), d.lunch != null ? C.dur(d.lunch) : "", d.late ? C.dur(d.late) : "", C.ST[d.st], d.a && d.a.note ? d.a.note : ""]);
  }));
  download("ponto-" + S.a.month + "-dia-a-dia.csv", rows);
}

/* ---- Dia a dia ---- */
function renderDays() {
  const root = $("#tabDays"), list = activeEmps();
  const e = list.find(x => x.id === S.a.sel) || list[0];
  if (!e) return root.replaceChildren(h("div", { class: "card" }, h("p", { class: "hint" }, "Cadastre alguém na aba Equipe primeiro.")));
  S.a.sel = e.id;
  const rows = rowsOf(e).reverse(), r = C.summary(rows);
  const dayCards = rows.map(d => {
    const right = h("span", null, d.st !== "normal" ? h("span", { class: "tag" + (d.st === "falta" || d.st === "incompleto" ? " bad" : "") }, C.ST[d.st]) : null, d.list.length ? C.dur(d.w) : "");
    const meta = h("div", { class: "bal", style: "display:flex;gap:14px;flex-wrap:wrap" },
      d.lunch != null ? h("span", { class: d.short ? "neg" : "" }, "Almoço " + C.dur(d.lunch) + (d.short ? " (curto)" : "")) : null,
      d.late ? h("span", { class: "neg" }, "Atraso " + C.dur(d.late)) : null);
    return h("div", { class: "day" },
      h("div", { class: "dayhead" }, h("strong", null, dayLabel(d.k)), right),
      C.balTxt(d) ? h("div", { class: "bal " + C.balCls(d) }, C.balTxt(d)) : null,
      meta.children.length ? meta : null,
      d.list.length ? h("div", { class: "chips" }, d.list.map((p, i) => h("span", { class: "chip" },
        h("small", null, C.label(i)), h("b", null, C.hhmm(p.ts)),
        p.manual ? h("small", null, "(manual)") : (p.dist != null ? h("small", null, p.dist + " m") : null),
        h("button", { "aria-label": "Apagar registro", onclick: () => delPunch(p) }, "✕")))) : null,
      d.a ? h("div", { class: "mark" }, h("span", null, C.ST[d.a.type] + (d.a.note ? ": " + d.a.note : "")),
        h("button", { onclick: () => delMark(d.a) }, "Remover")) : null);
  });
  const sumRow = (l, v, c) => h("div", { class: "srow" }, h("span", null, l), h("span", { class: c || "" }, v));
  root.replaceChildren(
    h("div", { class: "card" }, h("div", { class: "row2" },
      h("div", null, h("label", { class: "l" }, "Pessoa"), select(list.map(x => ({ v: x.id, t: x.name })), e.id, v => { S.a.sel = v; renderDays(); })),
      h("div", null, h("label", { class: "l" }, "Mês"), select(monthItems(), S.a.month, changeMonth)))),
    h("div", { class: "card" }, h("h2", null, "Registros do mês"), rows.length ? dayCards : h("p", { class: "hint" }, "Nenhum registro neste mês."),
      h("div", { class: "sumbox" },
        sumRow("Horas trabalhadas", C.dur(r.total)), sumRow("Horas extras", C.dur(r.extra), r.extra >= 60000 ? "pos" : ""),
        sumRow("Horas devendo", C.dur(-r.owed), r.owed <= -60000 ? "neg" : ""), sumRow("Saldo do mês", C.dur(r.bal, true), r.bal >= 60000 ? "pos" : r.bal <= -60000 ? "neg" : ""),
        sumRow("Faltas", String(r.faltas)), sumRow("Atestados", String(r.atestados)), sumRow("Abonos", String(r.abonos)),
        sumRow("Atrasos", r.atrasos ? r.atrasos + " (" + C.dur(r.atrasoMs) + ")" : "0", r.atrasos ? "neg" : ""), sumRow("Almoços curtos", String(r.curtos), r.curtos ? "neg" : ""))),
    h("div", { class: "card" }, h("details", null, h("summary", null, "Marcar falta, atestado ou abono"),
      h("form", { onsubmit: ev => addMark(ev, e) },
        h("div", { class: "row2", style: "margin-top:10px" },
          h("div", null, h("label", { class: "l" }, "Dia"), h("input", { type: "date", name: "date", value: C.dkey(Date.now()), required: true })),
          h("div", null, h("label", { class: "l" }, "O que marcar"), h("select", { name: "type" }, h("option", { value: "falta" }, "Falta"), h("option", { value: "atestado" }, "Atestado médico (abonado)"), h("option", { value: "abono" }, "Abono (outra falta justificada)")))),
        h("label", { class: "l", style: "margin-top:10px" }, "Observação (opcional)"), h("input", { type: "text", name: "note", maxLength: 80, placeholder: "Ex.: atestado médico" }),
        h("button", { class: "btn", type: "submit", style: "margin-top:10px;width:100%" }, "Salvar para " + e.name.split(" ")[0]),
        h("p", { class: "hint" }, "Falta tira as horas do dia do saldo. Atestado e abono perdoam as horas que faltaram, mas mantêm as horas extras se a pessoa trabalhou.")))),
    h("div", { class: "card" }, h("details", null, h("summary", null, "Adicionar um registro manual (esqueceu de bater?)"),
      h("form", { onsubmit: ev => addManual(ev, e) },
        h("div", { class: "row2", style: "margin-top:10px" },
          h("div", null, h("label", { class: "l" }, "Dia"), h("input", { type: "date", name: "date", value: C.dkey(Date.now()), required: true })),
          h("div", null, h("label", { class: "l" }, "Hora"), h("input", { type: "time", name: "time", required: true }))),
        h("button", { class: "btn", type: "submit", style: "margin-top:10px;width:100%" }, "Adicionar"),
        h("p", { class: "hint" }, "Os registros do dia são lidos em ordem: 1º entrada, 2º saída para almoço, 3º volta, 4º saída.")))));
}
async function delPunch(p) { if (!confirm("Apagar o registro das " + C.hhmm(p.ts) + "?")) return; await act(async () => { await F.deleteDoc(F.doc(db, "punches", p.id)); await loadMonth(); renderDays(); }, "Apagado"); }
async function delMark(a) { if (!confirm("Remover esta marcação?")) return; await act(async () => { await F.deleteDoc(F.doc(db, "absences", a.id)); await loadMonth(); renderDays(); }, "Removido"); }
async function addMark(ev, e) {
  ev.preventDefault(); const f = ev.target.elements, date = f.date.value;
  if (!date) return toast("Escolha o dia.");
  await act(async () => {
    await F.setDoc(F.doc(db, "absences", e.id + "_" + date), { emp: e.id, date, month: date.slice(0, 7), type: f.type.value, note: f.note.value.trim(), created: F.serverTimestamp() });
    if (date.slice(0, 7) !== S.a.month) S.a.month = date.slice(0, 7);
    await loadMonth(); renderDays();
  }, "Salvo ✔");
}
async function addManual(ev, e) {
  ev.preventDefault(); const f = ev.target.elements, d = new Date(f.date.value + "T" + f.time.value);
  if (isNaN(d.getTime())) return toast("Data ou hora inválida.");
  await act(async () => {
    await F.addDoc(F.collection(db, "punches"), { emp: e.id, uid: "", ts: F.Timestamp.fromDate(d), day: f.date.value, manual: true });
    if (f.date.value.slice(0, 7) !== S.a.month) S.a.month = f.date.value.slice(0, 7);
    await loadMonth(); renderDays();
  }, "Registro adicionado ✔");
}

/* ---- Loja ---- */
function renderStore() {
  const root = $("#tabStore"), st = S.a.store;
  const lat = h("input", { type: "number", step: "any", value: st ? st.lat : "" }), lng = h("input", { type: "number", step: "any", value: st ? st.lng : "" }), rad = h("input", { type: "number", min: "20", max: "2000", value: st ? st.radius : 100 });
  root.replaceChildren(h("div", { class: "card" }, h("h2", null, "Onde fica a loja"),
    h("p", null, st ? "Local salvo. Funcionários só batem o ponto a até " + st.radius + " m." : "Ainda não definido. Sem isso, ninguém consegue bater o ponto."),
    h("ol", { class: "steps" }, h("li", null, "Vá até a loja com este celular."), h("li", null, "Toque em \"Usar minha localização agora\" e permita a localização."), h("li", null, "Escolha a distância máxima (100 metros é um bom começo) e toque em Salvar.")),
    h("button", { class: "btn sec", style: "width:100%", onclick: async () => { try { const p = await getPosition(); lat.value = p.coords.latitude; lng.value = p.coords.longitude; toast("Localização lida (erro de " + Math.round(p.coords.accuracy) + " m). Agora toque em Salvar."); } catch (e) { toast(friendly(e)); } } }, "📍 Usar minha localização agora"),
    h("div", { class: "row2", style: "margin-top:12px" }, h("div", null, h("label", { class: "l" }, "Latitude"), lat), h("div", null, h("label", { class: "l" }, "Longitude"), lng)),
    h("label", { class: "l", style: "margin-top:10px" }, "Distância máxima da loja (metros)"), rad,
    h("button", { class: "btn", style: "width:100%;margin-top:12px", onclick: () => {
      const a = parseFloat(lat.value), b = parseFloat(lng.value), r = parseInt(rad.value, 10);
      if (!(a >= -90 && a <= 90) || !(b >= -180 && b <= 180) || !(r >= 20 && r <= 2000)) return toast("Confira a localização e a distância (de 20 a 2000 metros).");
      act(async () => { await F.setDoc(F.doc(db, "config", "store"), { lat: a, lng: b, radius: r }); S.a.store = { lat: a, lng: b, radius: r }; renderStore(); }, "Local da loja salvo ✔");
    } }, "Salvar")));
}

/* ------------------------------------------------------------------ */
/*  Início                                                             */
/* ------------------------------------------------------------------ */
function tick() {
  const d = new Date();
  $("#clock").textContent = C.pad(d.getHours()) + ":" + C.pad(d.getMinutes()) + ":" + C.pad(d.getSeconds());
  $("#date").textContent = d.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
  if (!$("#screenHome").hidden && S.emp) {
    const k = C.dkey(d.getTime());
    if (k !== S.lastDay) { S.lastDay = k; refreshToday().catch(() => {}); }
    else $("#worked").textContent = C.dur(C.workMs(S.today, true, d.getTime()));
  }
}

async function boot() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("COLE")) return show("Setup");
  try {
    const [app, au, fs] = await Promise.all([import(FB + "firebase-app.js"), import(FB + "firebase-auth.js"), import(FB + "firebase-firestore.js")]);
    F = fs; A = au;
    const a = app.initializeApp(firebaseConfig); auth = A.getAuth(a); db = F.getFirestore(a);
  } catch (e) { return fail(new Error("Não consegui carregar o Firebase. Confira a internet e tente de novo.")); }

  $("#errRetry").onclick = () => location.reload();
  $("#waitRefresh").onclick = () => startEmployee({ uid: S.uid }).catch(fail);
  $("#enrollBtn").onclick = enroll;
  $("#punchBtn").onclick = punch;
  ["goAdmin1", "goAdmin2", "goAdmin3"].forEach(id => $("#" + id).onclick = ev => { ev.preventDefault(); show("Login"); });
  $("#loginBack").onclick = () => { if (auth.currentUser && auth.currentUser.isAnonymous) startEmployee(auth.currentUser).catch(fail); };
  $("#loginForm").onsubmit = async ev => {
    ev.preventDefault();
    try { await A.signInWithEmailAndPassword(auth, $("#lgMail").value.trim(), $("#lgPass").value); $("#lgPass").value = ""; }
    catch (e) { toast(friendly(e)); }
  };
  $("#logout").onclick = () => A.signOut(auth);
  document.querySelectorAll("#screenAdmin .nav button").forEach(b => b.onclick = () => showTab(b.dataset.tab));

  tick(); setInterval(tick, 1000);
  A.onAuthStateChanged(auth, async user => {
    try {
      if (!user) { await A.signInAnonymously(auth); return; }
      if (!user.isAnonymous) {
        if ((user.email || "").toLowerCase() === String(adminEmail).toLowerCase()) await startAdmin();
        else { await A.signOut(auth); toast("Esta conta não é a do dono."); }
        return;
      }
      await startEmployee(user);
    } catch (e) { fail(e); }
  });
}
boot();
