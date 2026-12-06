import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";

export function createBoard(db, user, title) {
  // Metadata only. A new board has no items, edges, or copied drawings.
  const ref = doc(collection(db, "boards"));
  const email = (user.email || "").toLowerCase();
  return setDoc(ref, {
    title: (title || "").trim() || "Untitled board",
    ownerId: user.uid,
    ownerEmail: email,
    linkSharing: false,
    accessUids: [user.uid],
    inviteEmails: [],
    editorEmails: {},
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }).then(() => ref.id);
}

export function renameBoard(db, boardId, title) {
  return updateDoc(doc(db, "boards", boardId), {
    title: title.trim(),
    updatedAt: serverTimestamp(),
  });
}

export function setLinkSharing(db, boardId, enabled) {
  return updateDoc(doc(db, "boards", boardId), {
    linkSharing: !!enabled,
    updatedAt: serverTimestamp(),
  });
}

export function inviteEmail(db, boardId, email) {
  return updateDoc(doc(db, "boards", boardId), {
    inviteEmails: arrayUnion(email),
    updatedAt: serverTimestamp(),
  });
}

export function revokeInvite(db, boardId, email) {
  return updateDoc(doc(db, "boards", boardId), {
    inviteEmails: arrayRemove(email),
    updatedAt: serverTimestamp(),
  });
}

export function removeMember(db, boardId, uid) {
  return updateDoc(doc(db, "boards", boardId), {
    accessUids: arrayRemove(uid),
    [`editorEmails.${uid}`]: deleteField(),
    updatedAt: serverTimestamp(),
  });
}

export function joinBoard(db, user, boardId) {
  const email = (user.email || "").toLowerCase();
  return updateDoc(doc(db, "boards", boardId), {
    accessUids: arrayUnion(user.uid),
    [`editorEmails.${user.uid}`]: email,
    updatedAt: serverTimestamp(),
  });
}

export async function getBoard(db, boardId) {
  const snap = await getDoc(doc(db, "boards", boardId));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

export async function deleteBoard(db, boardId) {
  await deleteCollection(db, ["boards", boardId, "items"]);
  await deleteCollection(db, ["boards", boardId, "edges"]);
  await deleteDoc(doc(db, "boards", boardId));
}

async function deleteCollection(db, path) {
  const ref = collection(db, ...path);
  while (true) {
    const snap = await getDocs(query(ref, limit(400)));
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((item) => batch.delete(item.ref));
    await batch.commit();
    if (snap.size < 400) return;
  }
}

export function listenBoards(db, user, onData, onError) {
  const byAccess = new Map();
  const byInvite = new Map();
  const emit = () => {
    const merged = new Map([...byInvite, ...byAccess]);
    const boards = [...merged.values()];
    boards.sort((a, b) => timeOf(b) - timeOf(a));
    onData(boards);
  };
  const unsubAccess = onSnapshot(
    query(collection(db, "boards"), where("accessUids", "array-contains", user.uid)),
    (snap) => {
      byAccess.clear();
      snap.forEach((item) => byAccess.set(item.id, { id: item.id, ...item.data() }));
      emit();
    },
    onError,
  );
  const email = (user.email || "").toLowerCase();
  const unsubInvite = email
    ? onSnapshot(
      query(collection(db, "boards"), where("inviteEmails", "array-contains", email)),
      (snap) => {
        byInvite.clear();
        snap.forEach((item) => byInvite.set(item.id, { id: item.id, ...item.data() }));
        emit();
      },
      onError,
    )
    : () => {};
  return () => {
    unsubAccess();
    unsubInvite();
  };
}

export function listenBoard(db, boardId, onData, onError) {
  return onSnapshot(
    doc(db, "boards", boardId),
    (snap) => {
      if (!snap.exists()) onData(null);
      else onData({ id: snap.id, ...snap.data() });
    },
    onError,
  );
}

export function openScene(db, user, boardId, onError) {
  let items = new Map();
  let edges = new Map();
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn());

  const unsubItems = onSnapshot(
    collection(db, "boards", boardId, "items"),
    (snap) => {
      items = new Map();
      snap.forEach((item) => {
        const data = decodeItem(item.id, item.data());
        items.set(data.id, data);
      });
      emit();
    },
    onError,
  );
  const unsubEdges = onSnapshot(
    collection(db, "boards", boardId, "edges"),
    (snap) => {
      edges = new Map();
      snap.forEach((item) => {
        const data = item.data();
        edges.set(item.id, {
          id: item.id,
          from: data.from,
          to: data.to,
          kind: data.kind || "mind",
          route: data.route || "curve",
          label: data.label || "",
          color: data.color || "#8d877c",
          arrow: data.arrow === true,
        });
      });
      emit();
    },
    onError,
  );

  return {
    getItems: () => items,
    getEdges: () => edges,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async apply(writes) {
      for (let i = 0; i < writes.length; i += 400) {
        const group = writes.slice(i, i + 400);
        const batch = writeBatch(db);
        for (const write of group) {
          const ref = doc(db, "boards", boardId, write.coll, write.id);
          if (write.data == null) batch.delete(ref);
          else if (write.coll === "edges") {
            batch.set(ref, encodeEdge(write.data, user.uid));
          } else {
            batch.set(ref, encodeItem(write.data, user.uid));
          }
        }
        await batch.commit();
      }
    },
    destroy() {
      unsubItems();
      unsubEdges();
      listeners.clear();
    },
  };
}

function encodeItem(item, uid) {
  const data = { ...item };
  delete data.id;
  delete data.hidden;
  delete data.updatedAt;
  delete data.updatedBy;
  if (Array.isArray(data.points)) {
    data.points = data.points.map(([x, y]) => ({ x, y }));
  }
  data.updatedBy = uid;
  data.updatedAt = serverTimestamp();
  return data;
}

function decodeItem(id, data) {
  const item = { id, ...data };
  delete item.updatedAt;
  delete item.updatedBy;
  if (Array.isArray(item.points)) {
    item.points = item.points.map((point) => (Array.isArray(point) ? point : [point.x, point.y]));
  }
  return item;
}

function encodeEdge(edge, uid) {
  return {
    from: edge.from,
    to: edge.to,
    kind: edge.kind || "mind",
    route: edge.route || "curve",
    label: edge.label || "",
    color: edge.color || "#8d877c",
    arrow: edge.arrow === true,
    updatedBy: uid,
    updatedAt: serverTimestamp(),
  };
}

export function listenPresence(db, boardId, onData, onError) {
  return onSnapshot(
    collection(db, "boards", boardId, "presence"),
    (snap) => {
      const people = [];
      snap.forEach((item) => people.push({ uid: item.id, ...item.data() }));
      onData(people);
    },
    onError,
  );
}

export function writePresence(db, user, boardId, cursor) {
  return setDoc(doc(db, "boards", boardId, "presence", user.uid), {
    uid: user.uid,
    name: user.displayName || user.email || "Guest",
    color: cursor.color || "#1f4e79",
    x: cursor.x || 0,
    y: cursor.y || 0,
    laser: !!cursor.laser,
    points: Array.isArray(cursor.points) ? cursor.points.slice(0, 16) : [],
    updatedAt: serverTimestamp(),
  });
}

export function clearPresence(db, user, boardId) {
  return deleteDoc(doc(db, "boards", boardId, "presence", user.uid));
}

function timeOf(board) {
  const stamp = board.updatedAt || board.createdAt;
  return stamp && typeof stamp.toMillis === "function" ? stamp.toMillis() : 0;
}
