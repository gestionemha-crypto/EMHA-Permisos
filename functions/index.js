const { randomBytes } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');

initializeApp();
const db = getFirestore();
const auth = getAuth();
const admin = 'Administración';
const supervisor = 'Jefe de turno';
const operations = 'Jefe de Operaciones';
const roles = [supervisor, operations, admin, 'Gerencia', 'Contabilidad'];
const pending = 'Pendiente Operaciones';
const types = [
  'Permiso por horas', 'Permiso día completo', 'Permiso personal', 'Cambio de jornada',
  'Cambio de turno', 'Intercambio de turno', 'Cambio de descanso', 'Salida anticipada', 'Otro',
];

function text(value, max, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new HttpsError('invalid-argument', 'Revise los campos de la operación.');
  }
  return value.trim();
}

function date(value) {
  const input = text(value, 16);
  const parsed = new Date(input + ':00Z');
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 16) !== input) {
    throw new HttpsError('invalid-argument', 'Fecha u hora inválida.');
  }
  return input;
}

async function actor(transaction, request, role) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Inicie sesión.');
  const uid = request.auth.uid;
  const snapshot = await transaction.get(db.collection('profiles').doc(uid));
  const profile = snapshot.data();
  if (!profile?.active || profile.role !== role) {
    throw new HttpsError('permission-denied', 'El perfil no permite esta operación.');
  }
  return { uid, name: profile.name, role: profile.role };
}

function audit(transaction, user, action, target, note = '') {
  const event = { ...user, action, target, note, date: FieldValue.serverTimestamp() };
  transaction.create(db.collection('audit').doc(), event);
  return event;
}

exports.registerRequest = onCall(async (request) => {
  const data = request.data ?? {};
  const start = date(data.start);
  const end = date(data.end);
  const type = text(data.type, 60);
  if (end <= start || !types.includes(type)) {
    throw new HttpsError('invalid-argument', 'Revise el tipo de permiso y el rango de fechas.');
  }
  const requestKey = text(data.requestKey, 36);
  if (!/^[0-9a-f-]{36}$/.test(requestKey)) throw new HttpsError('invalid-argument', 'Clave inválida.');
  const folio = 'PER-' + requestKey.toUpperCase();
  const ref = db.collection('requests').doc(folio);
  return db.runTransaction(async transaction => {
    const user = await actor(transaction, request, supervisor);
    const existing = await transaction.get(ref);
    if (existing.exists) {
      if (existing.data().supervisorUid === user.uid) return { folio };
      throw new HttpsError('already-exists', 'El folio ya existe.');
    }
    const ci = text(data.worker, 64);
    const worker = (await transaction.get(db.collection('people').doc("ci-" + encodeURIComponent(ci)))).data();
    if (!worker?.active) throw new HttpsError('failed-precondition', 'Seleccione un trabajador activo.');
    const { date: ignored, ...log } = audit(transaction, user, 'Solicitud registrada', folio);
    transaction.create(ref, {
      id: folio, ci, worker: worker.name, cargo: worker.cargo,
      area: text(data.area, 120), reason: text(data.reason, 2000),
      replacement: text(data.replacement, 300, false),
      type, start, end, state: pending, supervisor: user.name, supervisorUid: user.uid,
      created: FieldValue.serverTimestamp(), log: [log],
    });
    transaction.create(db.collection('mail').doc(folio), {
      to: ['jsoto@mineraemha.com'],
      message: {
        subject: 'EMHA | Nueva solicitud ' + folio,
        text: 'Hay una solicitud pendiente de Operaciones. Folio: ' + folio +
          '\nhttps://gestionemha-crypto.github.io/EMHA-Permisos/',
      },
    });
    return { folio };
  });
});

exports.resolveRequest = onCall(async (request) => {
  const { id, state, note } = request.data ?? {};
  if (typeof id !== 'string' || !/^PER-[0-9A-F-]{36}$/.test(id) ||
      !['Autorizado', 'Rechazado'].includes(state)) {
    throw new HttpsError('invalid-argument', 'Resolución inválida.');
  }
  const observation = text(note, 2000, state === 'Rechazado');
  await db.runTransaction(async transaction => {
    const user = await actor(transaction, request, operations);
    const ref = db.collection('requests').doc(id);
    const row = (await transaction.get(ref)).data();
    if (row?.state !== pending) {
      throw new HttpsError('failed-precondition', 'La solicitud ya no está pendiente.');
    }
    const { date: ignored, ...event } = audit(transaction, user, state, id, observation);
    transaction.update(ref, {
      state, note: observation, authorizer: user.name, authorizerUid: user.uid,
      resolved: FieldValue.serverTimestamp(), log: [...row.log, event],
    });
  });
});

exports.savePeople = onCall(async (request) => {
  const entries = request.data?.entries;
  if (!Array.isArray(entries) || !entries.length || entries.length > 400) {
    throw new HttpsError('invalid-argument', 'Ingrese entre 1 y 400 trabajadores por carga.');
  }
  const people = entries.map(entry => {
    if (typeof entry?.active !== 'boolean') throw new HttpsError('invalid-argument', 'Estado inválido.');
    return { ci: text(entry.ci, 64), name: text(entry.name, 160),
      cargo: text(entry.cargo, 160, false), active: entry.active };
  });
  if (new Set(people.map(person => person.ci)).size !== people.length) {
    throw new HttpsError('invalid-argument', 'La carga contiene C.I. duplicados.');
  }
  await db.runTransaction(async transaction => {
    const user = await actor(transaction, request, admin);
    for (const person of people) {
      transaction.set(db.collection('people').doc("ci-" + encodeURIComponent(person.ci)), person);
    }
    audit(transaction, user, 'Maestro actualizado', 'people', String(people.length) + ' registros');
  });
});

exports.saveUser = onCall(async (request) => {
  const data = request.data ?? {};
  const email = text(data.email, 254).toLowerCase();
  const name = text(data.name, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !roles.includes(data.role) || typeof data.active !== 'boolean') {
    throw new HttpsError('invalid-argument', 'Correo, perfil o estado inválido.');
  }
  await db.runTransaction(transaction => actor(transaction, request, admin));
  let account;
  try {
    account = await auth.getUserByEmail(email);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    try {
      account = await auth.createUser({ email, password: randomBytes(32).toString('base64url') });
    } catch (creationError) {
      if (creationError.code !== 'auth/email-already-exists') throw creationError;
      account = await auth.getUserByEmail(email);
    }
  }
  await db.runTransaction(async transaction => {
    const user = await actor(transaction, request, admin);
    if (user.uid === account.uid && (!data.active || data.role !== admin)) {
      throw new HttpsError('failed-precondition', 'No puede retirar su propio acceso de Administración.');
    }
    transaction.set(db.collection('profiles').doc(account.uid), {
      name, email, role: data.role, active: data.active,
    });
    audit(transaction, user, 'Perfil actualizado', account.uid, data.role + (data.active ? ' · Activo' : ' · Inactivo'));
  });
});
