import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, onAuthStateChanged, sendPasswordResetEmail, signInWithEmailAndPassword, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { arrayUnion, collection, doc, getDoc, getFirestore, onSnapshot, query, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js';
import { firebaseConfig } from './firebase-config.js?v=20261201.1';

const $ = id => document.getElementById(id);
const admin = 'Administración';
const supervisor = 'Jefe de turno';
const operations = 'Jefe de Operaciones';
const roles = [supervisor, operations, admin, 'Gerencia', 'Contabilidad'];
const canManagePeople = data => data?.role === admin ||
  (data?.role === operations && data.managePeople === true);
const canRemoveRequest = row =>
  (profile?.role === operations && profile.email === 'jsoto@mineraemha.com') ||
  (profile?.role === supervisor && profile.email === 'jturno@mineraemha.com' &&
    row.supervisorUid === auth.currentUser?.uid);
const states = ['Pendiente Operaciones', 'Autorizado', 'Rechazado'];
const norm = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const status = message => { $('status').textContent = message; };
const error = cause => status(cause.message);
const formatDate = value => value?.toDate().toLocaleString('es-BO', { timeZone: 'America/La_Paz' }) ?? '';
let auth, db, functions, profile, stopProfile, requestKey;
let rows = [], people = [], users = [], listeners = [];
const call = (name, data) => httpsCallable(functions, name)(data);
$('userRole').replaceChildren(...roles.map(role => new Option(role, role)));

function filtered() {
  return rows.filter(row =>
    ($('filter').value === 'Todos' || row.state === $('filter').value) &&
    norm([row.worker, row.id, row.area, row.type].join(' ')).includes(norm($('search').value)) &&
    (!$('from').value || row.end.slice(0, 10) >= $('from').value) &&
    (!$('to').value || row.start.slice(0, 10) <= $('to').value)
  );
}

function stateTag(state) {
  const label = esc(state);
  return '<span class="tag" data-state="' + label + '">' + label + '</span>';
}

function renderMonthlySummary() {
  const month = $('summaryMonth').value || boliviaDate().slice(0, 7);
  const requests = rows.filter(row => row.start.startsWith(month + '-'));
  const formatDay = value => value.slice(0, 10).split('-').reverse().join('/');
  $('summaryRows').innerHTML = requests.map(row => {
    const start = formatDay(row.start);
    const end = formatDay(row.end);
    const dates = '<span>' + esc(start) + '</span>' +
      (start === end ? '' : '<span class="summary-end"> – ' + esc(end) + '</span>');
    return '<tr><td>' + esc(row.worker) + '</td><td>' + dates +
      '</td><td>' + stateTag(row.state) + '</td></tr>';
  }).join('') || '<tr><td colspan="3">No hay solicitudes para este mes.</td></tr>';
}

function render() {
  renderMonthlySummary();
  $('stats').innerHTML = states.map(state =>
    '<div class="stat"><b>' + rows.filter(row => row.state === state).length + '</b>' + state + '</div>'
  ).join('');
  $('records').innerHTML = filtered().map(row => {
    const id = esc(row.id);
    const resolution = profile?.role === operations && row.state === states[0]
      ? '<button data-id="' + id + '" data-state="Autorizado">Autorizar</button>' +
        '<button class="secondary" data-id="' + id + '" data-state="Rechazado">Rechazar</button>'
      : '';
    const remove = canRemoveRequest(row)
      ? '<button class="secondary" data-id="' + id + '" data-remove>Eliminar solicitud</button>'
      : '';
    const actions = resolution || remove ? '<div class="actions">' + resolution + remove + '</div>' : '';
    const history = row.log.map((event, index) =>
      '<p>' + esc(formatDate(index ? row.resolved : row.created)) + ' · ' + esc(event.role) + ' · ' +
      esc(event.name) + ' · ' + esc(event.action) + ' · ' + esc(event.note) + '</p>'
    ).join('');
    return '<details class="item request-detail"><summary>' + stateTag(row.state) + ' <strong>' +
      esc(row.worker) + '</strong></summary><p><strong>' + id + '</strong><br>' + esc(row.type) + ' · ' + esc(row.area) +
      '<br>' + esc(row.start.replace('T', ' ')) + ' — ' + esc(row.end.replace('T', ' ')) +
      '<br>Cargo: ' + esc(row.cargo) + ' · Jefe de turno: ' + esc(row.supervisor) +
      (row.note ? '<br>Observaciones: ' + esc(row.note) : '') +
      '</p><details><summary>Historial</summary>' + history + '</details>' + actions + '</details>';
  }).join('') || '<p>No hay solicitudes para mostrar.</p>';
}

function showUsers() {
  $('userList').innerHTML = users.map((user, index) =>
    '<div class="item">' + esc(user.name) + ' · ' + esc(user.email) + ' · ' + esc(user.role) +
    ' · ' + (user.active ? 'Activo' : 'Inactivo') + ' <button data-user="' + index + '">Editar</button></div>'
  ).join('');
}

function clearWorkspace() {
  listeners.forEach(stop => stop());
  listeners = [];
  rows = [];
  people = [];
  users = [];
  profile = null;
  requestKey = undefined;
  $('requestConfirmation').textContent = '';
  for (const id of ['form', 'userForm']) $(id).reset();
  $('workspace').hidden = true;
  $('session').textContent = '';
  render();
  showPeople();
  showUsers();
}

function subscribe(selection, callback) {
  listeners.push(onSnapshot(selection, snapshot => {
    callback(snapshot.docs.map(item => item.data()));
  }, error));
}

function boliviaDate() {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const date = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return date.year + '-' + date.month + '-' + date.day;
}

function setDefaultRequestDates(form) {
  const today = boliviaDate();
  const tomorrow = new Date(today + 'T00:00:00Z');
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  form.elements.start.value = today + 'T08:00';
  form.elements.end.value = tomorrow.toISOString().slice(0, 10) + 'T08:00';
}

function setFullDayEnd(form) {
  const { type, start, end } = form.elements;
  if (type.value === 'Permiso día completo' && start.value) {
    end.value = start.value.slice(0, 10) + 'T20:00';
  }
}

$('form').elements.type.addEventListener('change', () => setFullDayEnd($('form')));
$('form').elements.start.addEventListener('change', () => {
  const form = $('form');
  if (form.elements.start.value.slice(0, 10) !== form.elements.end.value.slice(0, 10)) {
    setFullDayEnd(form);
  }
});

function openWorkspace(user, data) {
  profile = data;
  $('workspace').hidden = false;
  $('create').hidden = data.role !== supervisor;
  $('master').hidden = !canManagePeople(data);
  $('users').hidden = data.role !== admin;
  $('stats').hidden = ['Gerencia', 'Contabilidad'].includes(data.role);
  $('summaryMonth').value = boliviaDate().slice(0, 7);
  renderMonthlySummary();
  $('session').textContent = data.name + ' · ' + data.role;
  $('form').elements.supervisor.value = data.name;
  if (data.role === supervisor) setDefaultRequestDates($('form'));
  status('');
  const requests = collection(db, 'requests');
  subscribe(data.role === supervisor ? query(requests, where('supervisorUid', '==', user.uid)) : requests, items => {
    rows = items.filter(row => !row.deletedAt)
      .sort((a, b) => (b.created?.toMillis() ?? 0) - (a.created?.toMillis() ?? 0));
    render();
  });
  if (data.role === supervisor || canManagePeople(data)) subscribe(collection(db, 'people'), items => {
    people = items.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    showPeople();
  });
  if (data.role === admin) subscribe(collection(db, 'profiles'), items => {
    users = items.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    showUsers();
  });
}

$('loginForm').onsubmit = async event => {
  event.preventDefault();
  try { await signInWithEmailAndPassword(auth, $('email').value.trim(), $('password').value); }
  catch { status('No se pudo iniciar sesión. Revise su correo y contraseña.'); }
  finally { $('password').value = ''; }
};
$('reset').onclick = async () => {
  if (!$('email').reportValidity()) return;
  try {
    await sendPasswordResetEmail(auth, $('email').value.trim());
    status('Si el correo está registrado, recibirá un enlace para recuperar la contraseña.');
  } catch { status('No se pudo solicitar la recuperación. Intente de nuevo.'); }
};
$('logout').onclick = () => signOut(auth).catch(error);
for (const id of ['filter', 'search', 'from', 'to']) $(id).oninput = render;
$('summaryMonth').oninput = renderMonthlySummary;

function requestEvent(action, id, note = '') {
  return { uid: auth.currentUser.uid, name: profile.name, role: profile.role, action, target: id, note };
}

$('form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const confirmation = $('requestConfirmation');
  confirmation.textContent = '';
  const data = Object.fromEntries(new FormData(form));
  if (data.end <= data.start) return status('La fecha final debe ser posterior a la inicial.');
  const worker = people.find(person => person.ci === data.worker && person.active);
  if (!worker) return status('Seleccione un trabajador activo.');
  const area = data.area.trim();
  if (!area || area.length > 120) {
    return status('Revise el área o turno.');
  }
  requestKey ??= crypto.randomUUID();
  const folio = 'PER-' + requestKey.toUpperCase();
  const ref = doc(db, 'requests', folio);
  const entry = requestEvent('Solicitud registrada', folio);
  button.disabled = true;
  try {
    try {
      await setDoc(ref, {
        id: folio, ci: worker.ci, worker: worker.name, workerId: 'ci-' + encodeURIComponent(worker.ci),
        cargo: worker.cargo, area, reason: data.type, replacement: '', type: data.type, start: data.start, end: data.end,
        state: states[0], supervisor: entry.name, supervisorUid: entry.uid, created: serverTimestamp(), log: [entry],
      });
    } catch (cause) {
      const existing = await getDoc(ref).catch(() => null);
      if (existing?.data()?.supervisorUid !== entry.uid) throw cause;
    }
    requestKey = undefined;
    form.reset();
    form.elements.supervisor.value = profile?.name ?? '';
    setDefaultRequestDates(form);
    workerOptions();
    status('');
    confirmation.textContent = 'Solicitud registrada. Folio ' + folio + '. Pendiente de aprobación de Operaciones.';
  } catch (cause) {
    if (['functions/invalid-argument', 'functions/failed-precondition'].includes(cause.code)) requestKey = undefined;
    error(cause);
  } finally { button.disabled = false; }
};
$('records').onclick = async event => {
  const button = event.target.closest('button[data-id]');
  if (!button) return;
  const { id, state } = button.dataset;
  if (button.hasAttribute('data-remove')) {
    const row = rows.find(item => item.id === id);
    if (!row || !canRemoveRequest(row) || !confirm('¿Eliminar la solicitud ' + id + '?')) return;
    button.disabled = true;
    try {
      const entry = requestEvent('Solicitud eliminada', id);
      await updateDoc(doc(db, 'requests', id), {
        deletedAt: serverTimestamp(), deletedByUid: entry.uid, log: arrayUnion(entry),
      });
      status('Solicitud eliminada.');
    } catch (cause) { error(cause); }
    finally { button.disabled = false; }
    return;
  }
  const note = prompt(state === states[2] ? 'Motivo obligatorio del rechazo' : 'Observación opcional', '');
  if (note === null || (state === states[2] && !note.trim())) return;
  if (note.trim().length > 2000) return status('La observación admite hasta 2000 caracteres.');
  button.disabled = true;
  try {
    const entry = requestEvent(state, id, note.trim());
    await updateDoc(doc(db, 'requests', id), {
      state, note: entry.note, authorizer: entry.name, authorizerUid: entry.uid,
      resolved: serverTimestamp(), log: arrayUnion(entry),
    });
    status('Resolución registrada.');
  } catch (cause) { error(cause); }
  finally { button.disabled = false; }
};
$('userForm').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const data = Object.fromEntries(new FormData(form));
  button.disabled = true;
  try {
    await call('saveUser', { ...data, active: data.active === 'true' });
    form.reset();
    status('Perfil guardado.');
  } catch (cause) { error(cause); }
  finally { button.disabled = false; }
};
$('userList').onclick = event => {
  const button = event.target.closest('button[data-user]');
  if (!button) return;
  const user = users[Number(button.dataset.user)];
  for (const key of ['email', 'name', 'role', 'active']) $('userForm').elements[key].value = user[key];
  $('userForm').elements.email.focus();
};

async function savePeople(entries) {
  if (!canManagePeople(profile) || !auth.currentUser) throw new Error('Su perfil no permite actualizar el maestro.');
  if (entries.length > 499) throw new Error('Carga hasta 499 registros por archivo para guardar el lote completo.');
  if (entries.some(({ ci, name, cargo }) =>
    !ci || ci.length > 64 || !name || name.length > 160 || cargo.length > 160
  )) throw new Error('Revise la longitud del C.I., nombre y cargo.');
  const batch = writeBatch(db);
  const audit = doc(collection(db, 'audit'));
  batch.set(audit, {
    uid: auth.currentUser.uid, name: profile.name, role: profile.role,
    action: 'Maestro actualizado', target: 'people',
    note: entries.length + ' registros', date: serverTimestamp(),
  });
  for (const { ci, name, cargo, active } of entries) {
    batch.set(doc(db, 'people', 'ci-' + encodeURIComponent(ci)), { ci, name, cargo, active, auditId: audit.id });
  }
  await batch.commit();
  status('Maestro de personal actualizado.');
}
async function editPerson(person) {
  const ci = person?.ci ?? norm(prompt('C.I.', ''));
  if (!ci) return;
  if (!person && people.some(item => item.ci === ci)) return status('El C.I. ya está registrado.');
  const name = prompt('Nombre y apellido', person?.name ?? '')?.trim();
  if (!name) return;
  const cargo = prompt('Ocupación', person?.cargo ?? '');
  if (cargo === null) return;
  await savePeople([{ ci, name, cargo, active: person?.active ?? true }]);
}
$('addPerson').onclick = () => editPerson().catch(error);
$('people').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.edit !== undefined) editPerson(people[Number(button.dataset.edit)]).catch(error);
  if (button.dataset.toggle !== undefined) {
    const person = people[Number(button.dataset.toggle)];
    savePeople([{ ...person, active: !person.active }]).catch(error);
  }
};
$('import').onchange = async event => {
  const field = event.currentTarget;
  try {
    const file = field.files[0];
    if (!file) return;
    field.disabled = true;
    if (!window.XLSX) throw new Error('La biblioteca Excel no está disponible.');
    const book = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const [headers = [], ...sheet] = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], {
      header: 1, raw: false, defval: '',
    });
    const aliases = [['CI', 'CARNET', 'CEDULA DE IDENTIDAD'], ['NOMBRE Y APELLIDO', 'NOMBRES Y APELLIDOS', 'NOMBRE COMPLETO', 'NOMBRE'], ['OCUPACION', 'CARGO', 'PUESTO']];
    const normalizedHeaders = headers.map(value => norm(value).replace(/\./g, '').replace(/\s+/g, ' '));
    const [ci, name, cargo] = aliases.map(labels => normalizedHeaders.findIndex(label => labels.includes(label)));
    if ([ci, name, cargo].includes(-1)) throw new Error('Encabezados requeridos: C.I., NOMBRE Y APELLIDO, OCUPACION.');
    const entries = sheet.filter(columns => columns.some(Boolean)).map(columns => ({
      ci: norm(columns[ci]), name: String(columns[name] ?? '').trim(), cargo: String(columns[cargo] ?? '').trim(), active: true,
    }));
    const ids = new Set(entries.map(person => person.ci));
    if (!entries.length || entries.some(person => !person.ci || !person.name) || ids.size !== entries.length) {
      throw new Error('Revise las filas incompletas o con C.I. duplicado.');
    }
    if (!confirm('¿Actualizar ' + entries.length + ' trabajadores del maestro?')) return;
    const missing = people.filter(person => person.active && !ids.has(person.ci));
    if (missing.length && confirm('¿Desactivar ' + missing.length + ' trabajadores ausentes de la planilla?')) {
      entries.push(...missing.map(person => ({ ...person, active: false })));
    }
    await savePeople(entries);
    $('importStatus').textContent = entries.length + ' registros actualizados.';
    $('masterDetails').open = false;
  } catch (cause) { $('importStatus').textContent = cause.message; }
  finally { field.value = ''; field.disabled = false; }
};
$('exportPeople').onclick = () => excel(people.map(({ ci, name, cargo, active }) => ({
  'C.I.': ci, 'NOMBRE Y APELLIDO': name, 'OCUPACIÓN': cargo, Activo: active ? 'Sí' : 'No',
})), 'EMHA_Maestro_Personal');

if (!firebaseConfig?.projectId) {
  status('El entorno Firebase de EMHA Permisos está pendiente de configuración.');
} else {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  auth.languageCode = 'es';
  db = getFirestore(app);
  functions = getFunctions(app, 'us-central1');
  onAuthStateChanged(auth, user => {
    stopProfile?.();
    clearWorkspace();
    $('login').hidden = Boolean(user);
    $('logout').hidden = !user;
    if (!user) return status('');
    status('Verificando acceso…');
    stopProfile = onSnapshot(doc(db, 'profiles', user.uid), snapshot => {
      const data = snapshot.data();
      if (data?.active && data.role === profile?.role && data.name === profile.name && data.email === profile.email &&
          canManagePeople(data) === canManagePeople(profile)) return;
      clearWorkspace();
      if (!data?.active || !roles.includes(data.role)) return status('Su cuenta no tiene un perfil activo.');
      openWorkspace(user, data);
    }, cause => {
      clearWorkspace();
      error(cause);
    });
  });
}
function excel(data,name){if(!window.XLSX)return alert('No se cargó la biblioteca Excel. Compruebe Internet.');let w=XLSX.utils.book_new();XLSX.utils.book_append_sheet(w,XLSX.utils.json_to_sheet(data),'Registro');XLSX.writeFile(w,name+'.xlsx')}
$('export').onclick=()=>{excel(filtered().map(r=>({Folio:r.id,Trabajador:r.worker,CI:r.ci,Cargo:r.cargo,Area:r.area,Tipo:r.type,Registro:formatDate(r.created),Desde:r.start,Hasta:r.end,Horas:(Date.parse(r.end+'Z')-Date.parse(r.start+'Z'))/3600000,JefeTurno:r.supervisor,Estado:r.state,Autoriza:r.authorizer,Resolucion:formatDate(r.resolved),Observaciones:r.note})), 'EMHA_Permisos')};
function workerOptions(){let q=norm($('workerSearch').value),old=$('worker').value;$('worker').innerHTML='<option value="">Seleccione trabajador</option>'+people.filter(p=>p.active&&norm(p.name+' '+p.ci).includes(q)).map(p=>`<option value="${esc(p.ci)}">${esc(p.name)} · ${esc(p.ci)}</option>`).join('');$('worker').value=old;$('worker').onchange()}
$('worker').onchange=()=>{$('form').elements.cargo.value=people.find(p=>p.ci===$('worker').value)?.cargo||''};$('workerSearch').oninput=workerOptions;
function showPeople(){$('people').innerHTML='<p>'+people.length+' trabajadores registrados</p>'+people.map((p,i)=>`<div class="item"><b>${esc(p.name)}</b> · ${esc(p.ci)} · ${esc(p.cargo)} · ${p.active?'Activo':'Inactivo'} <button class="secondary" data-edit="${i}">Editar</button> <button class="secondary" data-toggle="${i}">${p.active?'Desactivar':'Activar'}</button></div>`).join('');workerOptions()}
